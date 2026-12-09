import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isAttachment, readAttachment, safeName, saveAttachment } from '../attachments';
import { base64 } from '../util';
import { memoryPlatform } from './fakes';

const CHAT = '/home/me/.local/share/OpenPixel/Chat';
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
const url = (bytes: Uint8Array): string => 'data:image/png;base64,' + base64(bytes);

test('reference images are kept per chat, read back only from their folder', () => {
  const p = memoryPlatform();
  const a = saveAttachment(p, CHAT, 'c1abc', 'My Sprite (final).PNG', url(PNG));
  assert.equal(a, `${CHAT}/Attachments/c1abc/My-Sprite-final.png`);
  assert.deepEqual([...p.fs.read(a)], [...PNG]);
  const b = saveAttachment(p, CHAT, 'c1abc', 'My Sprite (final).PNG', url(PNG));
  assert.equal(b, `${CHAT}/Attachments/c1abc/My-Sprite-final-2.png`, 'a second picture with the same name keeps both');
  assert.equal(readAttachment(p, CHAT, a), url(PNG));
  assert.equal(isAttachment(p, CHAT, a), true);

  // Anything that is not a kept picture is refused.
  p.fs.write('/home/me/secret.png', PNG);
  assert.equal(readAttachment(p, CHAT, '/home/me/secret.png'), null);
  assert.equal(readAttachment(p, CHAT, `${CHAT}/Attachments/../../../secret.png`), null);
  assert.equal(readAttachment(p, CHAT, `${CHAT}/Attachments/c1abc/missing.png`), null);
  assert.equal(isAttachment(p, CHAT, '/home/me/secret.png'), false);
  assert.throws(() => saveAttachment(p, CHAT, '../x', 'a', url(PNG)), /Not a chat/);
  assert.throws(() => saveAttachment(p, CHAT, 'c1', 'a', 'data:image/jpeg;base64,AAAA'), /Only PNG/);
  assert.throws(() => saveAttachment(p, CHAT, 'c1', 'a', url(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9]))), /Only PNG/);
  assert.throws(() => saveAttachment(p, CHAT, 'c1', 'a', 'data:image/png;base64,***'), /could not be read/);
  assert.equal(safeName('...'), 'image');
});
