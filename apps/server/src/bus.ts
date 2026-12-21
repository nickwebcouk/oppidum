import { EventEmitter } from 'node:events';

export const bus = new EventEmitter();
bus.setMaxListeners(200);

export function announce(): void {
  bus.emit('change');
}
