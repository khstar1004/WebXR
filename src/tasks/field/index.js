import f01 from './f01_patrol.js';
import f02 from './f02_litter.js';
import f03 from './f03_radio.js';
import f04 from './f04_bounding.js';
import f05 from './f05_shell.js';
import f06 from './f06_haul.js';
import f07 from './f07_mine.js';
import f08 from './f08_entry.js';

/**
 * The eight field stations at 양평, in walking order round the site: camp,
 * the road west of it, the motor pool, then the range clearing. Every task
 * names its class in the Army taxonomy (`taxonomy`, see data/Taxonomy.js)
 * and the load it carries, which is what the dataset card is built from.
 */
export const FIELD_TASKS = [f01, f02, f03, f04, f05, f06, f07, f08];

export default FIELD_TASKS;
