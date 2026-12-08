// Selfie + GPS capture. The server (punch() in functions.sql) decides geofence, late and OT.
import { sb, must, rpc } from './supabase.js';
import { h, sheet, toast } from './ui.js';

/** Open the front camera, let the person take a selfie. Resolves with a JPEG Blob, or null if cancelled. */
export function captureSelfie(title = 'Take a selfie') {
  return new Promise((resolve) => {
    let stream = null; let done = false;
    const finish = (blob) => { if (done) return; done = true; stream?.getTracks().forEach((t) => t.stop()); s.close(); resolve(blob); };

    const video = h('video', { autoplay: true, playsinline: true, muted: true, class: 'cam' });
    const fallback = h('input', { type: 'file', accept: 'image/*', capture: 'user', class: 'hidden',
      onchange: async () => { const f = fallback.files[0]; if (f) finish(await shrink(f)); } });
    const msg = h('p', { class: 'muted center' }, 'Look at the camera, then tap Capture.');
    const snap = h('button', { class: 'btn primary block', onclick: async () => {
      if (!video.videoWidth) return;
      const c = document.createElement('canvas');
      const w = 480; c.width = w; c.height = Math.round((video.videoHeight / video.videoWidth) * w);
      c.getContext('2d').drawImage(video, 0, 0, c.width, c.height);
      c.toBlob((b) => finish(b), 'image/jpeg', 0.7);
    } }, 'Capture');
    const useFile = h('button', { class: 'btn ghost block', onclick: () => fallback.click() }, 'Use phone camera app instead');

    const s = sheet(title, h('div', {}, video, msg, snap, useFile, fallback), { onClose: () => finish(null) });

    if (!navigator.mediaDevices?.getUserMedia) {
      msg.textContent = 'This browser cannot open the camera here. Use the phone camera app button.';
      snap.disabled = true; return;
    }
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 640 } }, audio: false })
      .then((st) => { stream = st; video.srcObject = st; })
      .catch((e) => {
        snap.disabled = true;
        msg.textContent = e.name === 'NotAllowedError'
          ? 'Camera permission was blocked. Allow the camera in your browser settings, or use the phone camera app button.'
          : 'Camera not available (' + e.name + '). Use the phone camera app button.';
      });
  });
}

async function shrink(file) {
  const img = await createImageBitmap(file);
  const c = document.createElement('canvas');
  const w = Math.min(480, img.width); c.width = w; c.height = Math.round((img.height / img.width) * w);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise((r) => c.toBlob(r, 'image/jpeg', 0.7));
}

/** One location fix, only when called (no tracking). */
export function getLocation() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('This browser cannot read location.'));
    navigator.geolocation.getCurrentPosition(
      (p) => resolve({ lat: p.coords.latitude, lng: p.coords.longitude, accuracy: p.coords.accuracy }),
      (e) => reject(new Error(e.code === 1
        ? 'Location permission was blocked. Allow location for this site in your browser settings, then try again.'
        : e.code === 3 ? 'Could not get a location fix in time. Step outside or near a window and try again.'
        : 'Location is unavailable right now. Turn on GPS and try again.')),
      { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
  });
}

export async function uploadSelfie(blob, businessId, employeeId, prefix = 'punch') {
  const path = `${businessId}/${employeeId}/${prefix}-${Date.now()}.jpg`;
  await must(sb.storage.from('selfies').upload(path, blob, { contentType: 'image/jpeg', upsert: false }));
  return path;
}

/** Full clock-in/out: location first (fast fail), then selfie, upload, server punch. */
export async function doPunch(type, employee) {
  let loc;
  try { loc = await getLocation(); } catch (e) { toast(e.message, 'error'); return null; }
  const blob = await captureSelfie(type === 'in' ? 'Clock-in selfie' : 'Clock-out selfie');
  if (!blob) return null;
  const path = await uploadSelfie(blob, employee.business_id, employee.id, type);
  return rpc('punch', { p_type: type, p_lat: loc.lat, p_lng: loc.lng, p_accuracy: loc.accuracy, p_selfie_path: path });
}

/** Signed URL (5 minutes) for a private selfie. */
export async function selfieUrl(path) {
  if (!path) return null;
  const { data, error } = await sb.storage.from('selfies').createSignedUrl(path, 300);
  return error ? null : data.signedUrl;
}
