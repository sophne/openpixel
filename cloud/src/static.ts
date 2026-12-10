/* The few static files the server serves itself: the page that approves a device-code sign-in and the password
   reset page. They are read once
   at start from cloud/public and served from a fixed list (no path from a request ever reaches the disk). */
import { readFileSync } from 'node:fs';

const dir = new URL('../public/', import.meta.url);
const read = (name: string) => readFileSync(new URL(name, dir), 'utf8');

export const STATIC_FILES: Record<string, { type: string; body: string }> = {
  '/device': { type: 'text/html; charset=utf-8', body: read('device.html') },
  '/device.js': { type: 'text/javascript; charset=utf-8', body: read('device.js') },
  '/device.css': { type: 'text/css; charset=utf-8', body: read('device.css') },
  '/reset-password': { type: 'text/html; charset=utf-8', body: read('reset-password.html') },
  '/reset-password.js': { type: 'text/javascript; charset=utf-8', body: read('reset-password.js') },
};
