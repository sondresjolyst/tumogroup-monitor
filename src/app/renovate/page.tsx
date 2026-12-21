import type { Metadata } from 'next';
import { RenovateView } from '@/components/renovate/RenovateView';
import { requireOwner } from '@/lib/auth/options';
import { readPageData } from '@/lib/db/pool';
import { readGrafana } from '@/lib/grafana';
import { ScheduleConfigError, readSchedule } from '@/lib/schedule';

export const metadata: Metadata = { title: 'Renovate' };

export default async function RenovatePage() {
    await requireOwner();
    const now = new Date();
    let schedule;
    try {
        schedule = readSchedule(process.env, now);
    } catch (error) {
        if (!(error instanceof ScheduleConfigError)) throw error;
        return <RenovateView config={{ error: error.message }} state={null} runs={[]} now={now} />;
    }
    const { state, runs } = await readPageData();
    return <RenovateView config={{ schedule, grafana: readGrafana(process.env) }} state={state} runs={runs} now={now} />;
}
