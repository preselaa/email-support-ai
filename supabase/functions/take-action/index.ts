// Runs only when a logged-in person clicks: Send, Skip, Approve all, Refund, Cancel membership, tick a to-do.
import { serve } from '../_shared/runtime.ts';
import { handleAction } from '../_shared/api.ts';
serve(handleAction);
