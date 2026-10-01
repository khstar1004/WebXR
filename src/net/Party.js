/**
 * The socket to the party relay (`server/party.mjs`).
 *
 * Thin on purpose: connect, say hello, hand every message to whoever asked
 * for that type, and come back on our own if the link drops -- a headset that
 * sleeps for a minute should rejoin the room when it wakes, not need the page
 * reloaded. The relay runs on the same host and port as the page, so there is
 * no address to configure; the room comes off the URL.
 */
const PING_MS = 4000;

export class Party {
  /**
   * @param {{room?: string, name?: string, mode?: string, path?: string, code?: string|null}} o
   *   `code` joins by five-digit session code instead of room name; the room
   *   id then comes back in the welcome.
   */
  constructor({ room = 'main', name = '', mode = 'desktop', path = '/party', code = null, suffix = '' } = {}) {
    this.room = room;
    /**
     * Appended to the room name on the wire, never shown. Two operators in
     * the same named room but on different maps would otherwise share a hall
     * that only one of them can see; the map is part of the room's identity.
     */
    this.suffix = suffix;
    this.name = name;
    this.mode = mode;
    this.path = path;
    /** The code the socket is addressed by, if any (the room id comes back in the welcome). */
    this.joinCode = code;
    /** The room's five-digit session code, once known (joined by it, or issued). */
    this.code = code;
    /** Set when the relay refused the code on the URL; no reconnects follow. */
    this.denied = false;
    this.id = null;
    this.ws = null;
    this.connected = false;
    this._handlers = new Map();
    this._closed = false;
    this._retry = null;
    this._backoff = 1000;
    /** Round trip to the relay and back, seconds; null until measured. */
    this.rtt = null;
    /** LAN addresses the relay's machine answers on, best first (from the welcome). */
    this.hosts = [];
    /** The address the world reaches the relay's machine on (Tailscale Funnel), or null. */
    this.publicUrl = null;
    this._pings = new Map();
    this._pingN = 0;
    this._pingTimer = null;
    this._joined = 0;
  }

  _startPings() {
    clearInterval(this._pingTimer);
    this._pingTimer = setInterval(() => {
      if (!this.connected) return;
      const n = ++this._pingN;
      this._pings.set(n, performance.now());
      // keep only the last few outstanding; a lost pong must not leak
      for (const k of this._pings.keys()) if (n - k > 5) this._pings.delete(k);
      this.send({ t: 'ping', n });
    }, PING_MS);
  }

  get url() {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const q = this.joinCode ? `code=${encodeURIComponent(this.joinCode)}` : `room=${encodeURIComponent(this.room + this.suffix)}`;
    return `${proto}://${location.host}${this.path}?${q}`;
  }

  /** Ask the relay for a session code (the room's own, if it has one). */
  requestCode() {
    return this.send({ t: 'new_code' });
  }

  connect() {
    if (this.ws || this._closed) return this;
    let ws;
    try {
      ws = new WebSocket(this.url);
    } catch (e) {
      console.warn('[party] cannot open socket', e);
      this._scheduleRetry();
      return this;
    }
    this.ws = ws;
    ws.onopen = () => {
      this._backoff = 1000;
      ws.send(JSON.stringify({ t: 'hello', name: this.name, mode: this.mode }));
    };
    ws.onmessage = (e) => {
      let msg;
      try {
        msg = JSON.parse(e.data);
      } catch {
        return;
      }
      if (!msg || typeof msg.t !== 'string') return;
      if (msg.t === 'welcome') {
        this.id = msg.id;
        if (msg.room) this.room = this.suffix && msg.room.endsWith(this.suffix) ? msg.room.slice(0, -this.suffix.length) : msg.room;
        if (msg.code) this.code = msg.code;
        this.connected = true;
        if (Array.isArray(msg.hosts)) this.hosts = msg.hosts.filter((h) => typeof h === 'string');
        this.publicUrl = typeof msg.publicUrl === 'string' && /^https:\/\//.test(msg.publicUrl) ? msg.publicUrl : null;
        msg.rejoin = this._joined++ > 0;
        this._startPings();
      } else if (msg.t === 'denied') {
        // The code is wrong or has lapsed; coming back with the same one
        // would only be refused again.
        this.denied = true;
        this._closed = true;
      } else if (msg.t === 'code') {
        if (msg.code) this.code = msg.code;
      } else if (msg.t === 'pong') {
        const sent = this._pings.get(msg.n);
        if (sent !== undefined) {
          this._pings.delete(msg.n);
          const r = (performance.now() - sent) / 1000;
          this.rtt = this.rtt === null ? r : this.rtt * 0.7 + r * 0.3;
        }
        return;
      }
      this._emit(msg.t, msg);
      this._emit('*', msg);
    };
    ws.onclose = () => {
      const was = this.connected;
      this.connected = false;
      this.ws = null;
      clearInterval(this._pingTimer);
      this._pingTimer = null;
      if (was) this._emit('disconnect', {});
      this._scheduleRetry();
    };
    ws.onerror = () => {
      // onclose follows; nothing to do here that it will not do.
    };
    return this;
  }

  _scheduleRetry() {
    if (this._closed || this._retry) return;
    this._retry = setTimeout(() => {
      this._retry = null;
      this.connect();
    }, this._backoff);
    this._backoff = Math.min(15000, this._backoff * 1.7);
  }

  /**
   * Move this page into another room -- by code or by name -- on a fresh
   * socket, without a reload. The boot card's pairing flow (`joinByCode`,
   * `joinRoom` in main.js) is built on this; it used to be a `location.href`
   * reload, which on a headset was the whole asset download again.
   *
   * A refused code marks the party closed so it stops retrying; switching
   * away from it is what reopens it.
   *
   * @param {{code?: string|null, room?: string}} to
   */
  switchTo({ code = null, room = null } = {}) {
    clearTimeout(this._retry);
    this._retry = null;
    clearInterval(this._pingTimer);
    this._pingTimer = null;
    this._pings.clear();
    const ws = this.ws;
    this.ws = null;
    const was = this.connected;
    this.connected = false;
    this.id = null;
    if (ws) {
      // Its close handler would schedule a reconnect to the *old* room.
      ws.onclose = null;
      ws.onmessage = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        /* already gone */
      }
    }
    if (code) {
      this.joinCode = code;
      this.code = code;
    } else {
      this.joinCode = null;
      this.code = null;
      if (room) this.room = room;
    }
    this.denied = false;
    this._closed = false;
    this._backoff = 1000;
    // The first welcome in the new room is a join, not a rejoin.
    this._joined = 0;
    if (was) this._emit('disconnect', {});
    return this.connect();
  }

  /** Tell the room you are now in a headset (or back at a desk). */
  setMode(mode) {
    this.mode = mode;
    this.send({ t: 'mode', mode });
  }

  send(obj) {
    if (!this.connected || !this.ws || this.ws.readyState !== 1) return false;
    this.ws.send(JSON.stringify(obj));
    return true;
  }

  on(type, fn) {
    let list = this._handlers.get(type);
    if (!list) this._handlers.set(type, (list = []));
    list.push(fn);
    return this;
  }

  _emit(type, msg) {
    const list = this._handlers.get(type);
    if (!list) return;
    for (const f of list) {
      try {
        f(msg);
      } catch (e) {
        console.warn(`[party] handler for ${type} threw`, e);
      }
    }
  }

  close() {
    this._closed = true;
    clearTimeout(this._retry);
    clearInterval(this._pingTimer);
    this._retry = null;
    this._pingTimer = null;
    this.ws?.close();
    this.ws = null;
    this.connected = false;
  }
}
