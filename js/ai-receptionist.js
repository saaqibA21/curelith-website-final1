// Standalone client logic for Curelith AI Voice Receptionist Demo

const isLocal =
  window.location.hostname === 'localhost' ||
  window.location.hostname === '127.0.0.1' ||
  window.location.hostname === '';
const API_BASE = isLocal
  ? 'http://localhost:5000/voice-demo'
  : 'https://api.curelith.com/voice-demo';

const apiStatusBadge = document.getElementById('apiStatusBadge');
const apiKeyBanner = document.getElementById('apiKeyBanner');
const modelSelect = document.getElementById('modelSelect');
const voiceSelect = document.getElementById('voiceSelect');
const callBtn = document.getElementById('callBtn');
const callBtnLabel = document.getElementById('callBtnLabel');
const muteBtn = document.getElementById('muteBtn');
const muteIcon = document.getElementById('muteIcon');
const voiceOrb = document.getElementById('voiceOrb');
const callStatusText = document.getElementById('callStatusText');
const callTimerEl = document.getElementById('callTimer');
const transcriptLog = document.getElementById('transcriptLog');
const clearLogBtn = document.getElementById('clearLogBtn');
const textAssistForm = document.getElementById('textAssistForm');
const textAssistInput = document.getElementById('textAssistInput');
const textAssistBtn = document.getElementById('textAssistBtn');
const appointmentsList = document.getElementById('appointmentsList');
const appointmentsCount = document.getElementById('appointmentsCount');
const doctorsGrid = document.getElementById('doctorsGrid');
const datePicker = document.getElementById('datePicker');
const resetDemoBtn = document.getElementById('resetDemoBtn');

const bookDemoForm = document.getElementById('bookDemoForm');
const bookDemoBtn = document.getElementById('bookDemoBtn');
const bookDemoStatus = document.getElementById('bookDemoStatus');
const noiseShieldBtn = document.getElementById('noiseShieldBtn');
const pttModeBtn = document.getElementById('pttModeBtn');
const pttHoldBtn = document.getElementById('pttHoldBtn');
const gateIndicator = document.getElementById('gateIndicator');

let selectedLanguage = 'auto';
let noisyMode = true;
let pushToTalk = false;
let pttHolding = false;
let serverHealth = null;
let selectedDate = '';
let todayDate = '';
let tomorrowDate = '';

// Call & Audio state
let ws = null;
let inCall = false;
let isMuted = false;
let micStream = null;
let audioCtx = null;
let captureNode = null;
let playbackNode = null;
let isAssistantSpeaking = false;
let orbTargetLevel = 0;
let orbCurrentLevel = 0;
let orbRafId = null;
let callStartTime = 0;
let timerInterval = null;
let maxDemoSeconds = 300;
let activeSpeakerBubble = null;
let activeSpeaker = null;

function setOrbState(state, statusText) {
  voiceOrb.classList.remove('state-idle', 'state-connecting', 'state-listening', 'state-speaking');
  voiceOrb.classList.add(`state-${state}`);
  if (statusText) {
    callStatusText.textContent = statusText;
  }
}

function startOrbAnimation() {
  if (orbRafId !== null) return;
  const tick = () => {
    orbCurrentLevel += (orbTargetLevel - orbCurrentLevel) * 0.32;
    voiceOrb.style.setProperty('--level', orbCurrentLevel.toFixed(3));
    orbRafId = inCall ? requestAnimationFrame(tick) : null;
  };
  orbRafId = requestAnimationFrame(tick);
}

function updateOrbLevel(level) {
  orbTargetLevel = Math.min(1, Math.max(0, level * 5.5));
}

function clearEmptyState() {
  const empty = transcriptLog.querySelector('.empty-state');
  if (empty) empty.remove();
}

function appendTranscript(speaker, text) {
  if (!text) return;
  clearEmptyState();

  if (activeSpeaker === speaker && activeSpeakerBubble) {
    const bodyEl = activeSpeakerBubble.querySelector('.msg-body');
    bodyEl.textContent += text;
  } else {
    const bubble = document.createElement('div');
    bubble.className = `msg-bubble ${speaker}`;

    const label = document.createElement('span');
    label.className = 'msg-speaker';
    label.textContent = speaker === 'user' ? 'Caller (You)' : 'Meera (Curelith AI)';

    const body = document.createElement('span');
    body.className = 'msg-body';
    body.textContent = text;

    bubble.appendChild(label);
    bubble.appendChild(body);
    transcriptLog.appendChild(bubble);

    activeSpeaker = speaker;
    activeSpeakerBubble = bubble;
  }

  transcriptLog.scrollTop = transcriptLog.scrollHeight;
}

function appendToolPill(text, isError = false) {
  clearEmptyState();
  activeSpeaker = null;
  activeSpeakerBubble = null;

  const pill = document.createElement('div');
  pill.className = `tool-pill${isError ? ' error' : ''}`;
  pill.textContent = text;
  transcriptLog.appendChild(pill);
  transcriptLog.scrollTop = transcriptLog.scrollHeight;
}

function resetTimer() {
  if (timerInterval) {
    clearInterval(timerInterval);
    timerInterval = null;
  }
  callTimerEl.textContent = '00:00';
}

function startTimer() {
  callStartTime = Date.now();
  resetTimer();
  timerInterval = setInterval(() => {
    const secs = Math.floor((Date.now() - callStartTime) / 1000);
    const mm = String(Math.floor(secs / 60)).padStart(2, '0');
    const ss = String(secs % 60).padStart(2, '0');
    callTimerEl.textContent = `${mm}:${ss}`;

    if (secs >= maxDemoSeconds && inCall) {
      appendToolPill('Demo session time limit reached. Book a call below for full deployment.');
      endCall('Demo call limit reached');
    }
  }, 1000);
}

function stopPlaybackQueue() {
  isAssistantSpeaking = false;
  orbTargetLevel = 0;
  playbackNode?.port.postMessage({ type: 'clear' });
}

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64ToArrayBuffer(base64) {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function effectiveMicMuted() {
  return isMuted || (pushToTalk && !pttHolding);
}

function syncCaptureGateConfig() {
  captureNode?.port.postMessage({
    muted: effectiveMicMuted(),
    noisyMode,
  });
}

async function initAudioPipeline() {
  micStream = await navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: true,
      voiceIsolation: true,
    },
  });

  audioCtx = new AudioContext({ latencyHint: 'interactive' });
  if (audioCtx.state === 'suspended') {
    await audioCtx.resume();
  }

  await Promise.all([
    audioCtx.audioWorklet.addModule('./worklets/pcm-capture.js'),
    audioCtx.audioWorklet.addModule('./worklets/pcm-playback.js'),
  ]);

  const micSource = audioCtx.createMediaStreamSource(micStream);
  captureNode = new AudioWorkletNode(audioCtx, 'pcm-capture-processor');
  syncCaptureGateConfig();
  const silentGain = audioCtx.createGain();
  silentGain.gain.value = 0;

  captureNode.port.onmessage = (event) => {
    const { pcm, level, gateOpen } = event.data || {};
    if (typeof level === 'number' && !isAssistantSpeaking) {
      updateOrbLevel(level);
    }
    if (typeof gateOpen === 'boolean' && inCall) {
      gateIndicator.classList.remove('hidden');
      if (effectiveMicMuted()) {
        gateIndicator.textContent = pushToTalk ? 'Hold Space to Speak' : 'Mic Muted';
        gateIndicator.classList.remove('open');
      } else if (gateOpen) {
        gateIndicator.textContent = 'Voice Isolated';
        gateIndicator.classList.add('open');
      } else {
        gateIndicator.textContent = 'Room Noise Gated';
        gateIndicator.classList.remove('open');
      }
    }
    if (pcm && ws && ws.readyState === WebSocket.OPEN && inCall && !effectiveMicMuted()) {
      ws.send(
        JSON.stringify({
          realtimeInput: {
            audio: {
              data: arrayBufferToBase64(pcm),
              mimeType: 'audio/pcm;rate=16000',
            },
          },
        })
      );
    }
  };

  micSource.connect(captureNode);
  captureNode.connect(silentGain);
  silentGain.connect(audioCtx.destination);

  playbackNode = new AudioWorkletNode(audioCtx, 'pcm-playback-processor');
  playbackNode.port.onmessage = (event) => {
    const msg = event.data;
    if (!msg) return;
    if (typeof msg.level === 'number') {
      updateOrbLevel(msg.level);
    }
    if (msg.playing === true && !isAssistantSpeaking) {
      isAssistantSpeaking = true;
      setOrbState('speaking', 'Meera is speaking...');
    } else if (msg.playing === false && isAssistantSpeaking) {
      isAssistantSpeaking = false;
      updateOrbLevel(0);
      if (inCall) {
        setOrbState(
          'listening',
          isMuted ? 'Microphone muted. Unmute to speak.' : 'Connected — Meera is listening...'
        );
      }
    }
  };
  playbackNode.connect(audioCtx.destination);
}

function cleanupCallResources() {
  inCall = false;
  isMuted = false;
  isAssistantSpeaking = false;
  orbTargetLevel = 0;
  orbCurrentLevel = 0;
  if (orbRafId !== null) {
    cancelAnimationFrame(orbRafId);
    orbRafId = null;
  }
  voiceOrb.style.setProperty('--level', '0');
  resetTimer();
  stopPlaybackQueue();

  if (captureNode) {
    captureNode.disconnect();
    captureNode = null;
  }
  if (playbackNode) {
    playbackNode.disconnect();
    playbackNode = null;
  }
  if (audioCtx) {
    audioCtx.close().catch(() => {});
    audioCtx = null;
  }
  if (micStream) {
    micStream.getTracks().forEach((t) => t.stop());
    micStream = null;
  }
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    ws.close();
  }
  ws = null;

  callBtn.classList.remove('in-call');
  callBtnLabel.textContent = 'Start Live Demo Call';
  muteBtn.disabled = true;
  muteBtn.classList.remove('is-muted');
  muteIcon.textContent = 'Mic On';
  pttHoldBtn.disabled = true;
  pttHoldBtn.classList.remove('holding');
  pttHolding = false;
  gateIndicator.classList.add('hidden');
  textAssistInput.disabled = true;
  textAssistBtn.disabled = true;
  activeSpeaker = null;
  activeSpeakerBubble = null;
}

function endCall(statusMessage = 'Call ended. Click Start Live Demo Call to dial again.') {
  cleanupCallResources();
  setOrbState('idle', statusMessage);
}

function formatToolSummary(name, args = {}, result = {}) {
  if (name === 'check_availability') {
    return `Checked slots for ${args.doctorQuery || 'all doctors'} (${result.date || args.date || 'today'})`;
  }
  if (name === 'book_appointment') {
    if (result.success) {
      return `Booked ${result.appointment.id} — ${result.appointment.patientName} with ${result.appointment.doctorName} (${result.appointment.date} ${result.appointment.time12})`;
    }
    return `Booking failed: ${result.error}`;
  }
  if (name === 'cancel_appointment') {
    return result.success
      ? `Cancelled ${result.appointment.id}`
      : `Cancel failed: ${result.error}`;
  }
  if (name === 'reschedule_appointment') {
    return result.success
      ? `Rescheduled ${result.appointment.id} to ${result.appointment.date} ${result.appointment.time12}`
      : `Reschedule failed: ${result.error}`;
  }
  if (name === 'find_appointments') {
    return `Looked up appointments (${result.count ?? 0} found)`;
  }
  if (name === 'list_doctors') {
    return 'Checked clinic doctor directory';
  }
  return `Action: ${name}`;
}

async function handleLiveToolCalls(functionCalls) {
  const functionResponses = [];
  let mutatedBookings = false;

  for (const fc of functionCalls) {
    const { id, name, args } = fc;
    let result;
    try {
      const res = await fetch(`${API_BASE}/clinic/tool`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, args: args || {} }),
      });
      const data = await res.json();
      result = data.success ? data.result : { success: false, error: data.error };
      if (
        ['book_appointment', 'cancel_appointment', 'reschedule_appointment'].includes(name) &&
        result?.success
      ) {
        mutatedBookings = true;
      }
    } catch (err) {
      result = { success: false, error: err?.message || 'Tool execution failed' };
    }

    appendToolPill(formatToolSummary(name, args, result), result?.success === false);
    functionResponses.push({
      id,
      name,
      response: { output: result },
    });
  }

  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
  }

  if (mutatedBookings) {
    refreshDesk();
  }
}

async function startCall() {
  if (inCall) {
    endCall();
    return;
  }

  if (!serverHealth?.hasApiKey) {
    appendToolPill('Live demo voice service is not configured on the server yet.', true);
    setOrbState('idle', 'Set GEMINI_API_KEY on the backend to enable live calls.');
    return;
  }

  try {
    setOrbState('connecting', 'Securing ephemeral session & requesting microphone access...');
    callBtn.disabled = true;

    const [tokenRes] = await Promise.all([
      fetch(`${API_BASE}/live-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          language: selectedLanguage,
          voice: voiceSelect.value,
          model: modelSelect.value,
          noisyMode,
        }),
      }),
      initAudioPipeline(),
    ]);

    const tokenData = await tokenRes.json();
    if (!tokenRes.ok || !tokenData.success) {
      throw new Error(tokenData.error || 'Could not initialize live demo session.');
    }

    maxDemoSeconds = Number(tokenData.maxSessionSeconds || 300);

    const liveUrl = `${tokenData.wsEndpoint}?access_token=${encodeURIComponent(tokenData.token)}`;
    ws = new WebSocket(liveUrl);

    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          setup: {
            model: `models/${tokenData.model}`,
          },
        })
      );
    };

    ws.onmessage = async (event) => {
      let msg;
      try {
        const raw = event.data instanceof Blob ? await event.data.text() : event.data;
        msg = JSON.parse(raw);
      } catch {
        return;
      }

      if (msg.setupComplete) {
        inCall = true;
        startOrbAnimation();
        callBtn.disabled = false;
        callBtn.classList.add('in-call');
        callBtnLabel.textContent = 'End Demo Call';
        muteBtn.disabled = false;
        pttHoldBtn.disabled = false;
        gateIndicator.classList.remove('hidden');
        syncCaptureGateConfig();
        textAssistInput.disabled = false;
        textAssistBtn.disabled = false;
        startTimer();
        setOrbState('listening', 'Connected — Meera is greeting you...');

        ws.send(
          JSON.stringify({
            clientContent: {
              turns: [{ role: 'user', parts: [{ text: tokenData.greetingPrompt }] }],
              turnComplete: true,
            },
          })
        );
        return;
      }

      const sc = msg.serverContent;
      if (sc) {
        if (sc.interrupted) {
          stopPlaybackQueue();
          activeSpeaker = null;
          activeSpeakerBubble = null;
          setOrbState('listening', 'Listening...');
        }

        if (sc.inputTranscription?.text) {
          appendTranscript('user', sc.inputTranscription.text);
        }

        if (sc.outputTranscription?.text) {
          appendTranscript('assistant', sc.outputTranscription.text);
        }

        if (sc.modelTurn?.parts) {
          for (const part of sc.modelTurn.parts) {
            if (part.inlineData?.data) {
              const pcmBuffer = base64ToArrayBuffer(part.inlineData.data);
              playbackNode?.port.postMessage({ type: 'pcm', buffer: pcmBuffer }, [pcmBuffer]);
            }
          }
        }

        if (sc.turnComplete && activeSpeaker === 'assistant') {
          activeSpeaker = null;
          activeSpeakerBubble = null;
        }
      }

      if (msg.toolCall?.functionCalls?.length) {
        await handleLiveToolCalls(msg.toolCall.functionCalls);
      }
    };

    ws.onerror = () => {
      appendToolPill('Voice connection interrupted.', true);
      endCall('Connection error. Please try again.');
    };

    ws.onclose = () => {
      if (inCall) {
        endCall('Demo call disconnected.');
      }
    };
  } catch (err) {
    callBtn.disabled = false;
    cleanupCallResources();
    const message =
      err?.name === 'NotAllowedError'
        ? 'Microphone permission denied. Please allow mic access in your browser.'
        : err?.message || 'Unable to start live demo call.';
    appendToolPill(message, true);
    setOrbState('idle', message);
  }
}

// Language selector
document.querySelectorAll('.lang-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.lang-btn').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    selectedLanguage = btn.dataset.lang;
  });
});

// Crowd / TV Shield toggle
noiseShieldBtn.addEventListener('click', () => {
  noisyMode = !noisyMode;
  noiseShieldBtn.classList.toggle('active', noisyMode);
  noiseShieldBtn.textContent = noisyMode ? 'Crowd / TV Shield: ON' : 'Crowd / TV Shield: OFF';
  syncCaptureGateConfig();
});

// Push-to-Talk toggle
function setPttHolding(holding) {
  if (!inCall || !pushToTalk) return;
  if (pttHolding === holding) return;
  pttHolding = holding;
  pttHoldBtn.classList.toggle('holding', holding);
  pttHoldBtn.textContent = holding ? 'Listening... Release to Send' : 'Hold to Speak (Space)';
  syncCaptureGateConfig();
  if (!holding && ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
  }
}

pttModeBtn.addEventListener('click', () => {
  pushToTalk = !pushToTalk;
  pttHolding = false;
  pttModeBtn.classList.toggle('active', pushToTalk);
  pttModeBtn.textContent = pushToTalk ? 'Push-to-Talk: ON' : 'Push-to-Talk: OFF';
  pttHoldBtn.classList.toggle('hidden', !pushToTalk);
  muteBtn.classList.toggle('hidden', pushToTalk);
  syncCaptureGateConfig();
  if (pushToTalk && inCall && ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
  }
});

pttHoldBtn.addEventListener('pointerdown', (e) => {
  e.preventDefault();
  setPttHolding(true);
});
window.addEventListener('pointerup', () => setPttHolding(false));
window.addEventListener('pointercancel', () => setPttHolding(false));

window.addEventListener('keydown', (e) => {
  if (e.code !== 'Space' || !inCall || !pushToTalk) return;
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  e.preventDefault();
  setPttHolding(true);
});

window.addEventListener('keyup', (e) => {
  if (e.code !== 'Space' || !inCall || !pushToTalk) return;
  setPttHolding(false);
});

// Mute toggle
muteBtn.addEventListener('click', () => {
  if (!inCall) return;
  isMuted = !isMuted;
  syncCaptureGateConfig();
  if (isMuted && ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
  }
  muteBtn.classList.toggle('is-muted', isMuted);
  muteIcon.textContent = isMuted ? 'Muted' : 'Mic On';
  setOrbState(
    'listening',
    isMuted ? 'Microphone muted. Unmute to speak.' : 'Connected — Meera is listening...'
  );
});

callBtn.addEventListener('click', startCall);

clearLogBtn.addEventListener('click', () => {
  transcriptLog.innerHTML =
    '<div class="empty-state">Transcript cleared. Speak or send a message to continue.</div>';
  activeSpeaker = null;
  activeSpeakerBubble = null;
});

textAssistForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = textAssistInput.value.trim();
  if (!text || !ws || ws.readyState !== WebSocket.OPEN || !inCall) return;
  ws.send(
    JSON.stringify({
      clientContent: {
        turns: [{ role: 'user', parts: [{ text }] }],
        turnComplete: true,
      },
    })
  );
  appendTranscript('user', text);
  activeSpeaker = null;
  activeSpeakerBubble = null;
  textAssistInput.value = '';
});

// Book a Call / Discuss form handler
bookDemoForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  bookDemoStatus.classList.add('hidden');
  bookDemoBtn.disabled = true;
  bookDemoBtn.textContent = 'Submitting...';

  const formData = new FormData(bookDemoForm);
  const payload = {
    contactName: formData.get('contactName'),
    businessName: formData.get('businessName'),
    contactInfo: formData.get('contactInfo'),
    businessType: formData.get('businessType'),
    languages: formData.getAll('languages'),
    notes: formData.get('notes'),
    website: formData.get('website'),
  };

  try {
    const res = await fetch(`${API_BASE}/demo-requests`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const data = await res.json();
    if (!res.ok || !data.success) {
      throw new Error(data.error || 'Could not submit your request.');
    }
    bookDemoStatus.textContent = data.message;
    bookDemoStatus.className = 'form-status ok';
    bookDemoForm.reset();
  } catch (err) {
    bookDemoStatus.textContent = err?.message || 'Submission failed. Please try again.';
    bookDemoStatus.className = 'form-status err';
  } finally {
    bookDemoBtn.disabled = false;
    bookDemoBtn.textContent = 'Request a Discovery Call';
  }
});

// Reset demo data button
resetDemoBtn.addEventListener('click', async () => {
  resetDemoBtn.disabled = true;
  try {
    await fetch(`${API_BASE}/reset`, { method: 'POST' });
    await refreshDesk();
  } finally {
    resetDemoBtn.disabled = false;
  }
});

async function loadHealthAndConfig() {
  try {
    const res = await fetch(`${API_BASE}/health`);
    serverHealth = await res.json();

    todayDate = serverHealth.today;
    tomorrowDate = serverHealth.tomorrow;
    selectedDate = todayDate;
    datePicker.value = selectedDate;
    maxDemoSeconds = Number(serverHealth.maxDemoCallSeconds || 300);

    modelSelect.innerHTML = '';
    for (const m of serverHealth.allowedModels) {
      const opt = document.createElement('option');
      opt.value = m;
      opt.textContent = m;
      if (m === serverHealth.defaultModel) opt.selected = true;
      modelSelect.appendChild(opt);
    }

    voiceSelect.innerHTML = '';
    for (const v of serverHealth.allowedVoices) {
      const opt = document.createElement('option');
      opt.value = v;
      opt.textContent = v;
      if (v === serverHealth.defaultVoice) opt.selected = true;
      voiceSelect.appendChild(opt);
    }

    if (serverHealth.hasApiKey) {
      apiStatusBadge.textContent = 'Live Demo Ready';
      apiStatusBadge.className = 'status-pill status-ok';
      apiKeyBanner.classList.add('hidden');
    } else {
      apiStatusBadge.textContent = 'Demo Key Missing';
      apiStatusBadge.className = 'status-pill status-warn';
      apiKeyBanner.classList.remove('hidden');
    }
  } catch {
    apiStatusBadge.textContent = 'Backend Offline';
    apiStatusBadge.className = 'status-pill status-warn';
    setOrbState('idle', 'Unable to reach demo API server right now.');
  }
}

async function refreshDesk() {
  if (!todayDate) return;
  const dateParam = selectedDate || todayDate;
  try {
    const [aptsRes, availRes, docsRes] = await Promise.all([
      fetch(`${API_BASE}/appointments?date=${encodeURIComponent(dateParam)}`),
      fetch(`${API_BASE}/availability?date=${encodeURIComponent(dateParam)}`),
      fetch(`${API_BASE}/doctors`),
    ]);

    const { appointments } = await aptsRes.json();
    const availability = await availRes.json();
    const { doctors } = await docsRes.json();

    renderAppointments(appointments);
    renderDoctors(doctors, availability.doctors);
  } catch {
    // Ignore transient refresh failures
  }
}

function renderAppointments(appointments) {
  appointmentsCount.textContent = String(appointments.length);
  appointmentsList.innerHTML = '';

  if (appointments.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'empty-state';
    empty.textContent = `No appointments scheduled for ${selectedDate}.`;
    appointmentsList.appendChild(empty);
    return;
  }

  for (const apt of appointments) {
    const card = document.createElement('div');
    card.className = `apt-card${apt.status === 'cancelled' ? ' cancelled' : ''}`;

    const main = document.createElement('div');

    const top = document.createElement('div');
    top.className = 'apt-top';

    const idBadge = document.createElement('span');
    idBadge.className = 'apt-id';
    idBadge.textContent = apt.id;

    const nameEl = document.createElement('strong');
    nameEl.textContent = apt.patientName;

    const statusBadge = document.createElement('span');
    statusBadge.className = `apt-status ${apt.status}`;
    statusBadge.textContent = apt.status;

    top.append(idBadge, nameEl, statusBadge);

    const meta = document.createElement('div');
    meta.className = 'apt-meta';
    meta.textContent = `${apt.doctorName} · ${apt.time12 || apt.time} · Ph: ${apt.phone}${
      apt.reason ? ` · ${apt.reason}` : ''
    }`;

    main.append(top, meta);
    card.appendChild(main);

    if (apt.status === 'confirmed') {
      const cancelBtn = document.createElement('button');
      cancelBtn.className = 'btn-cancel-sm';
      cancelBtn.type = 'button';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', async () => {
        await fetch(`${API_BASE}/appointments/${encodeURIComponent(apt.id)}`, {
          method: 'DELETE',
        });
        await refreshDesk();
      });
      card.appendChild(cancelBtn);
    }

    appointmentsList.appendChild(card);
  }
}

function renderDoctors(doctors, availList) {
  doctorsGrid.innerHTML = '';
  const availById = new Map(availList.map((a) => [a.doctorId, a]));

  for (const doc of doctors) {
    const avail = availById.get(doc.id);
    const card = document.createElement('div');
    card.className = 'doc-card';

    const name = document.createElement('div');
    name.className = 'doc-name';
    name.textContent = doc.name;

    const local = document.createElement('div');
    local.className = 'doc-local';
    local.textContent = `${doc.specialty} · ${doc.nameTa}`;

    const tags = document.createElement('div');
    tags.className = 'doc-tags';
    const langTag = document.createElement('span');
    langTag.className = 'doc-tag';
    langTag.textContent = doc.languages.join(' / ');
    tags.append(langTag);

    const slots = document.createElement('div');
    slots.className = 'slot-list';
    const openSlots = avail?.availableSlots || [];
    if (openSlots.length === 0) {
      const none = document.createElement('span');
      none.className = 'muted small';
      none.textContent = 'Fully booked for this date';
      slots.appendChild(none);
    } else {
      for (const s of openSlots.slice(0, 6)) {
        const pill = document.createElement('span');
        pill.className = 'slot-pill';
        pill.textContent = s.time12;
        slots.appendChild(pill);
      }
      if (openSlots.length > 6) {
        const more = document.createElement('span');
        more.className = 'muted small';
        more.textContent = `+${openSlots.length - 6} more`;
        slots.appendChild(more);
      }
    }

    card.append(name, local, tags, slots);
    doctorsGrid.appendChild(card);
  }
}

document.querySelectorAll('.date-chip').forEach((btn) => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.date-chip').forEach((b) => b.classList.remove('active'));
    btn.classList.add('active');
    selectedDate = btn.dataset.dateMode === 'tomorrow' ? tomorrowDate : todayDate;
    datePicker.value = selectedDate;
    refreshDesk();
  });
});

datePicker.addEventListener('change', () => {
  if (!datePicker.value) return;
  document.querySelectorAll('.date-chip').forEach((b) => b.classList.remove('active'));
  selectedDate = datePicker.value;
  refreshDesk();
});

setInterval(() => {
  if (!inCall && selectedDate) {
    refreshDesk();
  }
}, 8000);

await loadHealthAndConfig();
await refreshDesk();
