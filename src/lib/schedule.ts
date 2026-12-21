import { CronExpressionParser } from 'cron-parser';

const DAY_MS = 24 * 60 * 60 * 1000;
/** Every search for a slot looks this far, so a weekly schedule always has a slot in range. */
const SEARCH_MS = 8 * DAY_MS;
const MAX_SCHEDULES = 20;

/** The Renovate run times, as 5 field cron strings read in one time zone. */
export interface Schedule {
    crons: string[];
    timeZone: string;
}

/** A schedule setting that is missing or wrong. The message names the setting and is safe to show. */
export class ScheduleConfigError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'ScheduleConfigError';
    }
}

interface Civil {
    year: number;
    month: number;
    day: number;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
    let found = formatters.get(timeZone);
    if (!found) {
        found = new Intl.DateTimeFormat('en-GB', {
            timeZone,
            year: 'numeric',
            month: 'numeric',
            day: 'numeric',
            hour: 'numeric',
            minute: 'numeric',
            second: 'numeric',
            hourCycle: 'h23',
        });
        formatters.set(timeZone, found);
    }
    return found;
}

/** The wall clock in the time zone at an instant, read back as if it were UTC. */
function wallClockMs(timeZone: string, instant: number): number {
    const parts: Record<string, number> = {};
    for (const part of formatter(timeZone).formatToParts(new Date(instant))) {
        if (part.type !== 'literal') parts[part.type] = Number(part.value);
    }
    return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

function offsetMs(timeZone: string, instant: number): number {
    return wallClockMs(timeZone, instant) - Math.floor(instant / 1000) * 1000;
}

function localDate(timeZone: string, instant: number): Civil {
    const wall = new Date(wallClockMs(timeZone, instant));
    return { year: wall.getUTCFullYear(), month: wall.getUTCMonth() + 1, day: wall.getUTCDate() };
}

function addDays(date: Civil, days: number): Civil {
    const shifted = new Date(Date.UTC(date.year, date.month - 1, date.day) + days * DAY_MS);
    return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1, day: shifted.getUTCDate() };
}

function isSunday(date: Civil): boolean {
    return new Date(Date.UTC(date.year, date.month - 1, date.day)).getUTCDay() === 0;
}

/** The instant at which the wall clock in the time zone shows midnight on the given date. */
function midnight(timeZone: string, date: Civil): number {
    const wall = Date.UTC(date.year, date.month - 1, date.day);
    const guess = wall - offsetMs(timeZone, wall);
    return wall - offsetMs(timeZone, guess);
}

/** Every planned slot from `from` up to but not including `to`, oldest first. */
export function slotsBetween(schedule: Schedule, from: number, to: number): number[] {
    const slots = new Set<number>();
    for (const cron of schedule.crons) {
        const interval = CronExpressionParser.parse(cron, { currentDate: new Date(from - 1000), tz: schedule.timeZone });
        for (;;) {
            const slot = interval.next().getTime();
            if (slot >= to) break;
            if (slot >= from) slots.add(slot);
        }
    }
    return [...slots].sort((a, b) => a - b);
}

function parseCrons(value: string | undefined): string[] {
    if (!value?.trim()) throw new ScheduleConfigError('RENOVATE_SCHEDULES is not set');
    let parsed: unknown;
    try {
        parsed = JSON.parse(value);
    } catch {
        throw new ScheduleConfigError('RENOVATE_SCHEDULES is not a JSON array');
    }
    if (!Array.isArray(parsed) || parsed.length === 0) throw new ScheduleConfigError('RENOVATE_SCHEDULES is not a JSON array of cron strings');
    if (parsed.length > MAX_SCHEDULES) throw new ScheduleConfigError(`RENOVATE_SCHEDULES has more than ${MAX_SCHEDULES} entries`);
    return parsed.map((cron, index) => {
        if (typeof cron !== 'string' || cron.trim().split(/\s+/).length !== 5) {
            throw new ScheduleConfigError(`RENOVATE_SCHEDULES entry ${index + 1} is not a cron string with 5 fields`);
        }
        try {
            CronExpressionParser.parse(cron.trim(), { tz: 'UTC' });
        } catch {
            throw new ScheduleConfigError(`RENOVATE_SCHEDULES entry ${index + 1} is not a valid cron string`);
        }
        return cron.trim();
    });
}

function parseTimeZone(value: string | undefined): string {
    const timeZone = value?.trim();
    if (!timeZone) throw new ScheduleConfigError('RENOVATE_TIME_ZONE is not set');
    try {
        new Intl.DateTimeFormat('en-GB', { timeZone });
    } catch {
        throw new ScheduleConfigError('RENOVATE_TIME_ZONE is not a known time zone');
    }
    return timeZone;
}

/** Reads RENOVATE_SCHEDULES and RENOVATE_TIME_ZONE. There is no default, so a missing setting throws. */
export function readSchedule(env: Record<string, string | undefined>, now: Date = new Date()): Schedule {
    const schedule = { crons: parseCrons(env.RENOVATE_SCHEDULES), timeZone: parseTimeZone(env.RENOVATE_TIME_ZONE) };
    const week = slotsBetween(schedule, now.getTime(), now.getTime() + SEARCH_MS);
    if (!week.some((slot) => isSunday(localDate(schedule.timeZone, slot)))) {
        throw new ScheduleConfigError('RENOVATE_SCHEDULES has no run on a Sunday');
    }
    return schedule;
}

export function cooldownEnd(releaseTimestamp: string, minimumReleaseAgeDays = 7): Date {
    return new Date(new Date(releaseTimestamp).getTime() + minimumReleaseAgeDays * DAY_MS);
}

/** The first planned Sunday slot at or after the given time. */
export function nextSundayRun(schedule: Schedule, after: Date): Date {
    const start = after.getTime();
    const slot = slotsBetween(schedule, start, start + SEARCH_MS).find((instant) => isSunday(localDate(schedule.timeZone, instant)));
    if (slot === undefined) throw new ScheduleConfigError('RENOVATE_SCHEDULES has no run on a Sunday');
    return new Date(slot);
}

/** The latest planned slot at or before the given time, or null when there is none in the last 8 days. */
export function plannedSlotBefore(schedule: Schedule, start: Date): Date | null {
    const time = start.getTime();
    const slot = slotsBetween(schedule, time - SEARCH_MS, time + 1).pop();
    return slot === undefined ? null : new Date(slot);
}

/** The most recent Sunday in the schedule's time zone that has fully ended, from midnight to midnight. */
export function lastEndedSunday(schedule: Schedule, now: Date): { start: Date; end: Date } {
    const today = localDate(schedule.timeZone, now.getTime());
    for (let offset = 1; offset <= 7; offset++) {
        const day = addDays(today, -offset);
        if (!isSunday(day)) continue;
        return { start: new Date(midnight(schedule.timeZone, day)), end: new Date(midnight(schedule.timeZone, addDays(day, 1))) };
    }
    throw new Error('No Sunday found');
}
