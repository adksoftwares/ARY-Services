import { io } from 'socket.io-client';
import { API_BASE } from '../config';

let sharedSocket = null;
let sharedToken = null;

export function getRealtimeOrigin() {
  if (/^https?:\/\//i.test(API_BASE)) {
    return API_BASE.replace(/\/api\/?$/, '');
  }
  if (typeof window !== 'undefined' && window.location?.origin) {
    return window.location.origin;
  }
  return 'http://localhost:4000';
}

export function getRealtimeSocket(token) {
  if (!token || typeof window === 'undefined') return null;
  if (sharedSocket && sharedToken === token) {
    if (!sharedSocket.connected && !sharedSocket.active) {
      sharedSocket.connect();
    }
    return sharedSocket;
  }

  if (sharedSocket) {
    sharedSocket.removeAllListeners();
    sharedSocket.disconnect();
    sharedSocket = null;
  }

  sharedToken = token;
  sharedSocket = io(getRealtimeOrigin(), {
    auth: { token },
    transports: ['websocket', 'polling'],
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1200
  });

  return sharedSocket;
}

export function disconnectRealtimeSocket() {
  if (sharedSocket) {
    sharedSocket.removeAllListeners();
    sharedSocket.disconnect();
    sharedSocket = null;
  }
  sharedToken = null;
}

export function subscribeRealtimeEvents(token, handlers = {}) {
  const socket = getRealtimeSocket(token);
  if (!socket) return () => {};

  const entries = Object.entries(handlers).filter(([, fn]) => typeof fn === 'function');
  for (const [eventName, handler] of entries) {
    socket.on(eventName, handler);
  }

  return () => {
    for (const [eventName, handler] of entries) {
      socket.off(eventName, handler);
    }
  };
}

export function emitDriverTelemetry(token, telemetry) {
  const socket = getRealtimeSocket(token);
  if (!socket || !telemetry) return false;
  if (!socket.connected) return false;
  socket.emit('driver:gps', telemetry);
  return true;
}

export function subscribeToRideChannel(token, jobId) {
  const socket = getRealtimeSocket(token);
  if (!socket || !jobId) return;
  if (socket.connected) {
    socket.emit('ride:subscribe', { jobId });
  } else {
    socket.once('connect', () => {
      socket.emit('ride:subscribe', { jobId });
    });
  }
}

export function declineOfferViaSocket(token, jobId) {
  const socket = getRealtimeSocket(token);
  if (!socket || !jobId || !socket.connected) return false;
  socket.emit('offer:decline', { jobId });
  return true;
}
