import { describe, expect, it } from 'vitest';
import { ScheduleConfigError, cooldownEnd, lastEndedSunday, nextSundayRun, plannedSlotBefore, readSchedule } from './schedule';
import { TEST_SCHEDULE } from './test-schedule';

const NOW = new Date('2026-11-02T10:00:00Z');

describe('readSchedule', () => {
    const read = (schedules: string | undefined, timeZone?: string | null) =>
        readSchedule({ RENOVATE_SCHEDULES: schedules, RENOVATE_TIME_ZONE: timeZone === undefined ? 'Europe/Oslo' : (timeZone ?? undefined) }, NOW);

    it('reads a JSON array of cron strings and a time zone', () => {
        expect(read('["30 21-23 * * 0", " 30 22 * * 1-6 "]')).toEqual({ crons: ['30 21-23 * * 0', '30 22 * * 1-6'], timeZone: 'Europe/Oslo' });
    });

    it.each([
        [undefined, 'RENOVATE_SCHEDULES is not set'],
        ['', 'RENOVATE_SCHEDULES is not set'],
        ['30 22 * * 0', 'RENOVATE_SCHEDULES is not a JSON array'],
        ['[]', 'RENOVATE_SCHEDULES is not a JSON array of cron strings'],
        ['{"a":1}', 'RENOVATE_SCHEDULES is not a JSON array of cron strings'],
        ['[1]', 'RENOVATE_SCHEDULES entry 1 is not a cron string with 5 fields'],
        ['["0 30 22 * * 0"]', 'RENOVATE_SCHEDULES entry 1 is not a cron string with 5 fields'],
        ['["@weekly"]', 'RENOVATE_SCHEDULES entry 1 is not a cron string with 5 fields'],
        ['["30 22 * * 0", "61 22 * * 1"]', 'RENOVATE_SCHEDULES entry 2 is not a valid cron string'],
        ['["30 22 * * 1-6"]', 'RENOVATE_SCHEDULES has no run on a Sunday'],
    ])('fails closed on schedules %j', (schedules, message) => {
        expect(() => read(schedules)).toThrow(new ScheduleConfigError(message));
    });

    it.each([
        [null, 'RENOVATE_TIME_ZONE is not set'],
        [' ', 'RENOVATE_TIME_ZONE is not set'],
        ['Mars/Olympus', 'RENOVATE_TIME_ZONE is not a known time zone'],
    ])('fails closed on time zone %j', (timeZone, message) => {
        expect(() => read('["30 22 * * 0"]', timeZone)).toThrow(new ScheduleConfigError(message));
    });
});

describe('cooldownEnd', () => {
    it('adds seven days by default', () => {
        expect(cooldownEnd('2026-10-29T13:13:22.526Z').toISOString()).toBe('2026-11-05T13:13:22.526Z');
    });

    it('uses the given number of days', () => {
        expect(cooldownEnd('2026-10-29T13:13:22.526Z', 3).toISOString()).toBe('2026-11-01T13:13:22.526Z');
    });
});

describe('nextSundayRun', () => {
    const next = (iso: string) => nextSundayRun(TEST_SCHEDULE, new Date(iso)).toISOString();

    it('finds the first slot on the coming Sunday', () => {
        expect(next('2026-11-05T13:13:22.526Z')).toBe('2026-11-08T02:15:00.000Z');
    });

    it('finds the first slot when the time is before it', () => {
        expect(next('2026-11-08T02:00:00Z')).toBe('2026-11-08T02:15:00.000Z');
    });

    it('returns the last slot when the time is exactly on it', () => {
        expect(next('2026-11-08T04:15:00Z')).toBe('2026-11-08T04:15:00.000Z');
    });

    it('moves to the next Sunday when the last slot has passed', () => {
        expect(next('2026-11-08T04:20:00Z')).toBe('2026-11-15T02:15:00.000Z');
    });

    it('handles the day the clocks change to summer time', () => {
        expect(next('2027-03-27T12:00:00Z')).toBe('2027-03-28T01:15:00.000Z');
    });

    it('uses summer time offsets after the change', () => {
        expect(next('2027-03-29T12:00:00Z')).toBe('2027-04-04T01:15:00.000Z');
    });

    it('uses the schedules from the settings, such as late evening runs', () => {
        const schedule = readSchedule({ RENOVATE_SCHEDULES: '["30 21-23 * * 0","30 22 * * 1-6"]', RENOVATE_TIME_ZONE: 'Europe/Oslo' }, NOW);
        expect(nextSundayRun(schedule, new Date('2026-11-08T22:00:00Z')).toISOString()).toBe('2026-11-08T22:30:00.000Z');
        expect(nextSundayRun(schedule, new Date('2026-11-08T22:31:00Z')).toISOString()).toBe('2026-11-15T20:30:00.000Z');
    });
});

describe('plannedSlotBefore', () => {
    const before = (iso: string) => plannedSlotBefore(TEST_SCHEDULE, new Date(iso))?.toISOString();

    it('picks the 03:15 slot on a weekday', () => {
        expect(before('2026-11-02T09:32:55Z')).toBe('2026-11-02T02:15:00.000Z');
    });

    it('picks the latest Sunday slot', () => {
        expect(before('2026-11-08T03:30:00Z')).toBe('2026-11-08T03:15:00.000Z');
    });

    it('falls back to the previous day before the first slot', () => {
        expect(before('2026-11-03T01:00:00Z')).toBe('2026-11-02T02:15:00.000Z');
    });

    it('returns the same instant when the time is exactly on the last Sunday slot', () => {
        expect(before('2026-11-08T04:15:00Z')).toBe('2026-11-08T04:15:00.000Z');
    });

    it('a millisecond before a slot belongs to the slot before it', () => {
        expect(before('2026-11-08T04:14:59.999Z')).toBe('2026-11-08T03:15:00.000Z');
    });

    it('falls back to the Saturday slot before the first Sunday slot', () => {
        expect(before('2026-11-08T01:00:00Z')).toBe('2026-11-07T02:15:00.000Z');
    });

    it('uses summer time offsets just after the clocks change', () => {
        expect(before('2027-03-28T01:20:00Z')).toBe('2027-03-28T01:15:00.000Z');
    });

    it('is null when no slot was planned in the last 8 days', () => {
        expect(plannedSlotBefore({ crons: ['0 3 1 1 *'], timeZone: 'UTC' }, new Date('2026-11-02T00:00:00Z'))).toBeNull();
    });
});

describe('lastEndedSunday', () => {
    const window = (iso: string, schedule = TEST_SCHEDULE) => {
        const { start, end } = lastEndedSunday(schedule, new Date(iso));
        return [start.toISOString(), end.toISOString()];
    };

    it('picks the Sunday before a weekday', () => {
        expect(window('2026-11-02T17:00:00Z')).toEqual(['2026-10-31T23:00:00.000Z', '2026-11-01T23:00:00.000Z']);
    });

    it('picks the previous Sunday while the current Sunday is still going', () => {
        expect(window('2026-11-08T12:00:00Z')).toEqual(['2026-10-31T23:00:00.000Z', '2026-11-01T23:00:00.000Z']);
    });

    it('picks the Sunday that ended a minute ago', () => {
        expect(window('2026-11-08T23:01:00Z')).toEqual(['2026-11-07T23:00:00.000Z', '2026-11-08T23:00:00.000Z']);
    });

    it('spans 23 hours on the day the clocks change to summer time', () => {
        expect(window('2027-03-29T12:00:00Z')).toEqual(['2027-03-27T23:00:00.000Z', '2027-03-28T22:00:00.000Z']);
    });

    it('uses the time zone of the schedule', () => {
        expect(window('2026-11-02T17:00:00Z', { ...TEST_SCHEDULE, timeZone: 'UTC' })).toEqual(['2026-11-01T00:00:00.000Z', '2026-11-02T00:00:00.000Z']);
    });
});
