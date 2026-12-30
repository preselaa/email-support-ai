// Stores, keys, inboxes, people, playbook, settings and Paste mode. Keys are write-only: never sent back to the browser.
import { serve } from '../_shared/runtime.ts';
import { handleAdmin } from '../_shared/api.ts';
serve(handleAdmin);
