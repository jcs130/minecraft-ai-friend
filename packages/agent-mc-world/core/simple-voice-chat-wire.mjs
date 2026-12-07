import { randomBytes, createCipheriv } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

export const SVC_FRAME_MS = 20;
export const SVC_SEND_AHEAD_FRAMES = 25;

// Rebase on late wakes instead of bursting overdue packets into the receiver's jitter buffer.
export class SvcFrameClock {
  constructor(now = () => performance.now(), wait = sleep) {
    this.now = now;
    this.wait = wait;
    this.next = null;
  }
  async waitForSlot() {
    const slot = this.next ?? this.now();
    let now = this.now();
    while (now < slot) {
      await this.wait(Math.ceil(slot - now));
      now = this.now();
    }
    this.next = (now - slot >= SVC_FRAME_MS / 2 ? now : slot) + SVC_FRAME_MS;
  }
}

export function vint(n) {
  const out = [];
  do {
    let byte = n & 127;
    n >>>= 7;
    if (n) byte |= 128;
    out.push(byte);
  } while (n);
  return Buffer.from(out);
}

export function readv(data, offset) {
  let n = 0, s = 0, p = offset;
  for (; p < data.length && s < 35; s += 7) {
    const v = data[p++];
    n |= (v & 127) << s;
    if (!(v & 128)) return [n, p];
  }
  throw Error('SVC_VARINT_INVALID');
}

export function encryptedSvcPacket({ key, uuid }, id, body) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-128-gcm', key, iv);
  const encrypted = Buffer.concat([
    iv, cipher.update(Buffer.concat([Buffer.from([id]), body])), cipher.final(), cipher.getAuthTag(),
  ]);
  return Buffer.concat([Buffer.from([255]), uuid, vint(encrypted.length), encrypted]);
}
