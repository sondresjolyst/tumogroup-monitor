import type { Schedule } from './schedule';

/** The old GitHub Actions slots: Sunday 03:15, 04:15 and 05:15, and 03:15 on other days, Oslo time. */
export const TEST_SCHEDULE: Schedule = { crons: ['15 3-5 * * 0', '15 3 * * 1-6'], timeZone: 'Europe/Oslo' };
