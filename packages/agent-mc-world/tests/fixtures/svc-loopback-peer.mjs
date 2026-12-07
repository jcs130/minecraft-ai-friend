import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { createSocket } from 'node:dgram';
import { parentPort, workerData } from 'node:worker_threads';
import { readv, vint } from '../../core/simple-voice-chat.mjs';

const socket = createSocket('udp4');
const key = Buffer.from(workerData.key);
const playerId = Buffer.from(workerData.playerId);
let received = 0;

function send(type, remote) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-128-gcm', key, iv);
  const bytes = Buffer.concat([iv, cipher.update(Buffer.from([type])), cipher.final(), cipher.getAuthTag()]);
  socket.send(Buffer.concat([Buffer.from([255]), vint(bytes.length), bytes]), remote.port, remote.address);
}

socket.on('message', (packet, remote) => {
  const at = performance.now();
  if (packet[0] !== 255 || !packet.subarray(1, 17).equals(playerId)) {
    throw new Error('Unexpected SVC client frame');
  }
  const [length, start] = readv(packet, 17);
  const bytes = packet.subarray(start, start + length);
  const decipher = createDecipheriv('aes-128-gcm', key, bytes.subarray(0, 12));
  decipher.setAuthTag(bytes.subarray(-16));
  const audio = Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
  switch (audio[0]) {
    case 5: send(6, remote); break;
    case 9: send(10, remote); break;
    case 1: {
      const [size, offset] = readv(audio, 1);
      const sequence = Number(audio.readBigInt64BE(offset + size));
      const whisper = audio.readUInt8(offset + size + 8);
      parentPort.postMessage({ type: 'frame', at, sequence, size, whisper, received: ++received });
      break;
    }
  }
});

socket.bind(0, '127.0.0.1', () => {
  parentPort.postMessage({ type: 'ready', port: socket.address().port });
});
