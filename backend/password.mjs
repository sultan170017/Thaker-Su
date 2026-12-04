import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { randomBytes, pbkdf2Sync } from 'node:crypto';

const muted = new Writable({ write(_chunk, _encoding, done) { done(); } });
const input = createInterface({ input: process.stdin, output: muted, terminal: true });
process.stderr.write('Personal password (minimum 16 characters): ');
const password = await input.question('');
input.close();
process.stderr.write('\n');
if (password.length < 16) throw new Error('Use at least 16 characters.');
const salt = randomBytes(16);
console.log(salt.toString('hex') + ':' + pbkdf2Sync(password, salt, 100000, 32, 'sha256').toString('hex'));
