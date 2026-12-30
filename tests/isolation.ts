import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll } from 'vitest';

// Every suite starts from scratch. Some existing integration tests feed
// taste-filter via the mobile queue, even when only the DB is overridden.
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'wb-suite-'));
process.env.WORKBENCH_DATA_DIR = path.join(scratch, 'data');
process.env.WORKBENCH_SKILLS_DIR = path.join(scratch, 'skills');
process.env.WORKBENCH_POSTS_DIR = path.join(scratch, 'posts');
process.env.WORKBENCH_REDACTION_RULES = path.join(scratch, 'redaction-rules.local.json');
process.env.ENABLE_MODEL_API = 'false';
process.env.DISABLE_MOBILE_GATEWAY = 'true';
delete process.env.GEMINI_API_KEY;
delete process.env.TIKHUB_API_KEY;
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }));
