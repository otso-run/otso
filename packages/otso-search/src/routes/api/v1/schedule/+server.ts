import { json } from '@sveltejs/kit';
import type { RequestHandler } from './$types';
import { ApiError, authorize, handle } from '$lib/server/v1/http';
import { readSchedule, setSchedule } from '$lib/server/control';

// How often this Mac syncs on its own.
export const GET: RequestHandler = ({ request }) =>
  handle(async () => {
    await authorize(request, 'read');
    return json({ schedule: await readSchedule() });
  });

// Body: { "everyMinutes": 60 } to sync on a timer, or { "everyMinutes": null } to stop.
export const PUT: RequestHandler = ({ request }) =>
  handle(async () => {
    await authorize(request, 'sync');
    const body = await request.json().catch(() => null);
    const every = body?.everyMinutes;
    if (every !== null && !(Number.isInteger(every) && every >= 5 && every <= 1440)) {
      throw new ApiError(400, 'bad_request', 'everyMinutes must be a whole number from 5 to 1440, or null to stop.');
    }
    return json({ schedule: await setSchedule(every) });
  });
