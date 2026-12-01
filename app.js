(() => {
  const $ = (id) => document.getElementById(id);
  const welcome = $("welcome");
  const room = $("room");
  const messages = $("messages");
  const toastNode = $("toast");
  const MAX_FILE_SIZE = 20 * 1024 * 1024;
  const CHUNK_SIZE = 16 * 1024;

  let peer;
  let dataConnection;
  let mediaCall;
  let localStream;
  let remotePeerId;
  let currentRoomId;
  let outgoingFile = false;
  const incomingFiles = new Map();
  let toastTimer;

  function toast(message) {
    toastNode.textContent = message;
    toastNode.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastNode.classList.remove("show"), 3200);
  }

  function setStatus(message, connected) {
    const status = $("connectionStatus");
    status.querySelector("span").textContent = message;
    status.classList.toggle("connected", Boolean(connected));
    $("friendName").textContent = connected ? "दोस्त जुड़ गए" : "दोस्त का इंतज़ार";
    $("friendStatus").textContent = connected ? "इस कमरे में मौजूद" : "लिंक भेजकर बुलाएँ";
    $("friendAvatar").textContent = connected ? "✓" : "?";
    $("friendDot").classList.toggle("waiting", !connected);
    $("audioCall").disabled = !connected;
    $("videoCall").disabled = !connected;
  }

  function addSystem(text) {
    const item = document.createElement("div");
    item.className = "system-message";
    item.textContent = text;
    messages.appendChild(item);
    messages.scrollTop = messages.scrollHeight;
  }

  function addMessage(text, mine, file) {
    const empty = messages.querySelector(".empty-state");
    if (empty) empty.remove();
    const bubble = document.createElement("div");
    bubble.className = `bubble ${mine ? "mine" : "theirs"}`;
    if (text) {
      const body = document.createElement("div");
      body.textContent = text;
      bubble.appendChild(body);
    }
    if (file) {
      const link = document.createElement("a");
      link.href = file.url;
      link.download = file.name;
      link.textContent = `↓ ${file.name}`;
      bubble.appendChild(link);
      if (file.type.startsWith("image/")) {
        const image = document.createElement("img");
        image.src = file.url;
        image.alt = file.name;
        bubble.appendChild(image);
      } else if (file.type.startsWith("video/")) {
        const video = document.createElement("video");
        video.src = file.url;
        video.controls = true;
        video.playsInline = true;
        bubble.appendChild(video);
      }
    }
    const time = document.createElement("small");
    time.textContent = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    bubble.appendChild(time);
    messages.appendChild(bubble);
    messages.scrollTop = messages.scrollHeight;
  }

  function getRoomIdFromInput(value) {
    const trimmed = value.trim();
    try {
      const parsed = new URL(trimmed);
      return parsed.searchParams.get("room") || "";
    } catch {
      return trimmed.replace(/[^a-z0-9]/gi, "").toLowerCase();
    }
  }

  function showRoom(id, isHost) {
    currentRoomId = id;
    welcome.classList.add("hidden");
    room.classList.remove("hidden");
    $("roomCode").textContent = id.toUpperCase();
    const url = new URL(location.href);
    url.searchParams.set("room", id);
    history.replaceState({}, "", url);
    if (isHost) sessionStorage.setItem(`sath-host-${id}`, "1");
    else sessionStorage.removeItem(`sath-host-${id}`);
  }

  function createPeer(id, isHost, targetId) {
    if (typeof Peer === "undefined") {
      toast("कनेक्शन सेवा लोड नहीं हुई। इंटरनेट जाँचकर पेज फिर खोलें।");
      return;
    }
    setStatus("कनेक्शन हो रहा है…", false);
    peer = new Peer(id, { debug: 0 });

    peer.on("open", (peerId) => {
      const roomId = isHost ? peerId : targetId;
      showRoom(roomId, isHost);
      if (isHost) addSystem("कमरा तैयार है। लिंक कॉपी करके अपने दोस्त को भेजें।");
      else connectToRoom(roomId);
    });

    peer.on("connection", (connection) => {
      if (dataConnection && dataConnection.open) {
        connection.close();
        return;
      }
      acceptConnection(connection);
    });

    peer.on("call", (call) => {
      if (remotePeerId && call.peer !== remotePeerId) {
        call.close();
        return;
      }
      receiveCall(call);
    });

    peer.on("error", (error) => {
      if (error.type === "peer-unavailable") {
        setStatus("कमरा नहीं मिला", false);
        toast("यह कमरा अभी उपलब्ध नहीं है। लिंक जाँचें या कमरा बनाने वाले से पूछें।");
      } else if (error.type === "unavailable-id" && isHost) {
        sessionStorage.removeItem(`sath-host-${id}`);
        peer.destroy();
        const newId = randomRoomId();
        history.replaceState({}, "", `${location.pathname}?room=${newId}`);
        createPeer(newId, true);
      } else {
        setStatus("कनेक्शन में समस्या", false);
        toast("कनेक्शन नहीं हो पाया। कृपया इंटरनेट जाँचकर फिर कोशिश करें।");
      }
    });
  }

  function randomRoomId() {
    const bytes = new Uint8Array(7);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => (byte % 36).toString(36)).join("");
  }

  function connectToRoom(id) {
    if (!peer || dataConnection) return;
    remotePeerId = id;
    acceptConnection(peer.connect(id, { reliable: true }));
  }

  function acceptConnection(connection) {
    dataConnection = connection;
    remotePeerId = connection.peer;
    connection.on("open", () => {
      setStatus("दोस्त जुड़ गए", true);
      addSystem("आपका दोस्त कमरे में आ गया।");
    });
    connection.on("data", handleData);
    connection.on("close", () => {
      if (dataConnection === connection) {
        dataConnection = null;
        remotePeerId = null;
        closeCall();
        setStatus("लिंक का इंतज़ार", false);
        addSystem("दूसरा व्यक्ति कमरे से चला गया।");
      }
    });
    connection.on("error", () => toast("मैसेज भेजने में समस्या हुई। फिर कोशिश करें।"));
  }

  function handleData(data) {
    if (data instanceof ArrayBuffer || data instanceof Uint8Array) {
      const transfer = incomingFiles.values().next().value;
      if (!transfer) return;
      const chunk = data instanceof Uint8Array
        ? data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
        : data;
      if (transfer.received + chunk.byteLength > transfer.size) {
        incomingFiles.clear();
        toast("फ़ाइल का डेटा सही नहीं है।");
        return;
      }
      transfer.chunks.push(chunk);
      transfer.received += chunk.byteLength;
      return;
    }
    if (!data || typeof data !== "object") return;
    if (data.type === "text" && typeof data.text === "string" && data.text.length <= 2000) {
      addMessage(data.text, false);
    } else if (
      data.type === "file-start"
      && typeof data.id === "string"
      && typeof data.name === "string"
      && data.name.length <= 180
      && typeof data.mime === "string"
      && (data.mime.startsWith("image/") || data.mime.startsWith("video/"))
      && Number.isSafeInteger(data.size)
      && data.size >= 0
      && data.size <= MAX_FILE_SIZE
    ) {
      incomingFiles.clear();
      incomingFiles.set(data.id, { name: data.name, type: data.mime, size: data.size, chunks: [], received: 0 });
    } else if (data.type === "file-end") {
      const transfer = incomingFiles.get(data.id);
      if (!transfer) return;
      incomingFiles.delete(data.id);
      if (transfer.received !== transfer.size) {
        toast("फ़ाइल पूरी नहीं मिली। कृपया दोबारा भेजें।");
        return;
      }
      const blob = new Blob(transfer.chunks, { type: transfer.type });
      addMessage("", false, { name: transfer.name, type: transfer.type, url: URL.createObjectURL(blob) });
      addSystem("फ़ाइल सीधे दूसरे डिवाइस से मिली।");
    }
  }

  function send(data) {
    if (!dataConnection || !dataConnection.open) {
      toast("मैसेज भेजने के लिए पहले दोस्त के जुड़ने का इंतज़ार करें।");
      return false;
    }
    dataConnection.send(data);
    return true;
  }

  async function copyRoomLink() {
    try {
      await navigator.clipboard.writeText(location.href);
      $("copyStatus").textContent = "लिंक कॉपी हो गया!";
    } catch {
      $("copyStatus").textContent = location.href;
    }
  }

  async function startCall(videoEnabled) {
    if (!remotePeerId || !dataConnection?.open) {
      toast("कॉल से पहले अपने दोस्त के जुड़ने का इंतज़ार करें।");
      return;
    }
    if (!navigator.mediaDevices?.getUserMedia) {
      toast("कॉल के लिए HTTPS वेबसाइट या localhost इस्तेमाल करें।");
      return;
    }
    try {
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: videoEnabled });
      $("localVideo").srcObject = localStream;
      $("mediaStage").classList.remove("hidden");
      mediaCall = peer.call(remotePeerId, localStream, { metadata: { video: videoEnabled } });
      watchCall(mediaCall);
      $("hangup").classList.remove("hidden");
      $("audioCall").classList.add("hidden");
      $("videoCall").classList.add("hidden");
      addSystem(videoEnabled ? "वीडियो कॉल शुरू हुई।" : "वॉइस कॉल शुरू हुई।");
    } catch (error) {
      closeCall();
      toast(error.name === "NotAllowedError" ? "कॉल के लिए माइक्रोफ़ोन/कैमरा की अनुमति दें।" : "कॉल शुरू नहीं हो सकी। डिवाइस की अनुमति जाँचें।");
    }
  }

  async function receiveCall(call) {
    if (!navigator.mediaDevices?.getUserMedia) {
      toast("कॉल लेने के लिए HTTPS वेबसाइट या localhost इस्तेमाल करें।");
      call.close();
      return;
    }
    if (mediaCall) {
      call.close();
      return;
    }
    try {
      toast("दोस्त की कॉल आ रही है…");
      const videoEnabled = Boolean(call.metadata && call.metadata.video);
      localStream = await navigator.mediaDevices.getUserMedia({ audio: true, video: videoEnabled });
      $("localVideo").srcObject = localStream;
      $("mediaStage").classList.remove("hidden");
      call.answer(localStream);
      mediaCall = call;
      watchCall(call);
      $("hangup").classList.remove("hidden");
      $("audioCall").classList.add("hidden");
      $("videoCall").classList.add("hidden");
    } catch {
      call.close();
      closeCall();
      toast("कॉल लेने के लिए माइक्रोफ़ोन/कैमरा की अनुमति दें।");
    }
  }

  function watchCall(call) {
    call.on("stream", (stream) => {
      $("remoteVideo").srcObject = stream;
      $("remotePlaceholder").classList.toggle("hidden", stream.getVideoTracks().length > 0);
      $("mediaStage").classList.remove("hidden");
    });
    call.on("close", closeCall);
    call.on("error", () => {
      closeCall();
      toast("कॉल कनेक्ट नहीं हो सकी। फिर कोशिश करें।");
    });
  }

  function closeCall() {
    if (mediaCall) {
      const call = mediaCall;
      mediaCall = null;
      call.close();
    }
    if (localStream) localStream.getTracks().forEach((track) => track.stop());
    localStream = null;
    $("localVideo").srcObject = null;
    $("remoteVideo").srcObject = null;
    $("remotePlaceholder").classList.remove("hidden");
    $("mediaStage").classList.add("hidden");
    $("hangup").classList.add("hidden");
    $("audioCall").classList.remove("hidden");
    $("videoCall").classList.remove("hidden");
  }

  $("createRoom").addEventListener("click", () => createPeer(randomRoomId(), true));

  $("joinForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const id = getRoomIdFromInput($("roomInput").value);
    if (!/^[a-z0-9]{6,16}$/.test(id)) {
      toast("सही रूम लिंक या कोड डालें।");
      return;
    }
    createPeer(undefined, false, id);
  });

  $("copyLink").addEventListener("click", copyRoomLink);
  $("messageForm").addEventListener("submit", (event) => {
    event.preventDefault();
    const input = $("messageInput");
    const text = input.value.trim();
    if (!text || !send({ type: "text", text })) return;
    addMessage(text, true);
    input.value = "";
  });

  $("fileInput").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    event.target.value = "";
    if (!file) return;
    if (!file.type.startsWith("image/") && !file.type.startsWith("video/")) {
      toast("सिर्फ़ फ़ोटो और वीडियो भेज सकते हैं।");
      return;
    }
    if (file.size > MAX_FILE_SIZE) {
      toast("फ़ाइल 20 MB से छोटी चुनें।");
      return;
    }
    if (!dataConnection?.open) {
      toast("पहले दोस्त के जुड़ने का इंतज़ार करें।");
      return;
    }
    if (outgoingFile) {
      toast("एक फ़ाइल पहले से भेजी जा रही है।");
      return;
    }
    outgoingFile = true;
    $("fileInput").disabled = true;
    const id = crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
    if (!send({ type: "file-start", id, name: file.name, mime: file.type, size: file.size })) {
      outgoingFile = false;
      $("fileInput").disabled = false;
      return;
    }
    try {
      for (let offset = 0; offset < file.size; offset += CHUNK_SIZE) {
        const chunk = await file.slice(offset, offset + CHUNK_SIZE).arrayBuffer();
        if (!dataConnection?.open) throw new Error("connection-closed");
        dataConnection.send(chunk);
        while (dataConnection.dataChannel && dataConnection.dataChannel.bufferedAmount > 512 * 1024) {
          await new Promise((resolve) => setTimeout(resolve, 40));
        }
      }
      send({ type: "file-end", id });
      addMessage("", true, { name: file.name, type: file.type, url: URL.createObjectURL(file) });
    } catch {
      toast("फ़ाइल भेजी नहीं जा सकी। कनेक्शन जाँचकर फिर कोशिश करें।");
    } finally {
      outgoingFile = false;
      $("fileInput").disabled = false;
    }
  });

  $("audioCall").addEventListener("click", () => startCall(false));
  $("videoCall").addEventListener("click", () => startCall(true));
  $("hangup").addEventListener("click", () => {
    closeCall();
    addSystem("कॉल समाप्त हुई।");
  });
  $("leaveRoom").addEventListener("click", () => {
    if (currentRoomId) sessionStorage.removeItem(`sath-host-${currentRoomId}`);
    closeCall();
    if (dataConnection) dataConnection.close();
    if (peer) peer.destroy();
    location.href = location.pathname;
  });

  const params = new URLSearchParams(location.search);
  const roomId = params.get("room");
  if (roomId && /^[a-z0-9]{6,16}$/i.test(roomId)) {
    const id = roomId.toLowerCase();
    const isHost = sessionStorage.getItem(`sath-host-${id}`) === "1";
    if (isHost) createPeer(id, true);
    else createPeer(undefined, false, id);
  }
})();
