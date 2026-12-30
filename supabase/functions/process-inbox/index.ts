// The email worker. Runs every minute for every active store (see supabase/cron.sql), and when someone presses "Check now".
// Reads each connected inbox → saves every email first → works the job list (lookup, AI draft, code check).
import { serve } from '../_shared/runtime.ts';
import { handleWorker } from '../_shared/api.ts';
serve(handleWorker);
