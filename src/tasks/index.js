import t01 from './t01_radio.js';
import t02 from './t02_medkit.js';
import t03 from './t03_ugv.js';
import t04 from './t04_inspection.js';
import t05 from './t05_loadout.js';
import t06 from './t06_cable.js';
import t07 from './t07_maintenance.js';
import t08 from './t08_fault.js';

/**
 * Bay order == walking order. Difficulty ramps as you go around the hall,
 * so a first-time visitor who starts at bay 01 gets an easy win before the
 * long maintenance sequences.
 */
export const TASKS = [t01, t02, t03, t04, t05, t06, t07, t08];

export default TASKS;
