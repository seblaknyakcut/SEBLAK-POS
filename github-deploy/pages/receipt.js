function receiptLink(exp, compact = false) {
  if (!exp.photo_id || !/^exp-[a-z0-9-]+$/i.test(exp.id)) return "";
  if (compact) return `<button type="button" class="receipt-icon w-10 h-10 rounded-lg" aria-label="Lihat foto" title="Lihat foto" onclick="event.stopPropagation(); showReceipt('${exp.id}')">
    <svg class="w-5 h-5" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="9" cy="9" r="2"/><path d="m4 19 5-5 3 3 5-6 4 4"/>
    </svg>
  </button>`;
  return `<button type="button" class="receipt-link" onclick="showReceipt('${exp.id}')">Lihat foto</button>`;
}

async function showReceipt(id) {
  const expense = expenses.find(e => e.id === id);
  try {
    const blob = await parent.expensePhotos.read(outlet,id,expense.photo_id);
    const dialog = document.createElement("dialog");
    dialog.className = "receipt-view";
    const date = new Date(expense.createdAt || expense.timestamp);
    const when = date.toLocaleDateString("id-ID",{day:"numeric",month:"short",year:"numeric"}) +
      " · " + date.toLocaleTimeString("id-ID",{hour:"2-digit",minute:"2-digit"});
    dialog.setAttribute("aria-label","Detail pengeluaran");
    dialog.innerHTML = `
      <button type="button" aria-label="Tutup foto"><svg width="22" height="22" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M6 18L18 6"/></svg></button>
      <img alt="Foto pengeluaran">
      <section class="receipt-info">
        <div><strong>${html(expense.expense_name)}</strong><b>Rp ${expense.amount.toLocaleString("id-ID")}</b></div>
        <div><span>${html(expense.category)}</span><time>${html(when)}</time></div>
      </section>`;
    const url = URL.createObjectURL(blob);
    const image = dialog.querySelector("img");
    image.onload = () => dialog.style.setProperty("--photo-ratio", image.naturalWidth / image.naturalHeight);
    image.src = url;
    dialog.querySelector("button").onclick = () => dialog.close();
    dialog.onclose = () => { URL.revokeObjectURL(url); dialog.remove(); };
    document.body.append(dialog);
    dialog.showModal();
  } catch { showNotification("Foto belum tersedia. Periksa koneksi dan sinkronisasi.", "error"); }
}

function openCamera(button) {
  if (button.busy || document.querySelector(".camera-page")) return;
  const modal = document.createElement("dialog");
  modal.className = "camera-page";
  modal.setAttribute("aria-label","Foto pengeluaran");
  modal.innerHTML = `
    <header><button type="button" id="cancelShot">← Batal</button></header>
    <div class="camera-stage"><div class="lens"><video autoplay muted playsinline></video><canvas hidden></canvas></div></div>
    <p role="status">Menyiapkan kamera…</p>
    <footer><button id="snap" disabled aria-label="Ambil foto"></button>
      <button hidden id="retryShot">Foto ulang</button>
      <button hidden id="useShot">Pakai foto</button></footer>`;
  document.body.append(modal);
  const find = sel => modal.querySelector(sel);
  const video = find("video"), canvas = find("canvas"), status = find("p");
  const snap = find("#snap"), retry = find("#retryShot"), use = find("#useShot");
  const lens = find(".lens");
  const frame = window.frameElement;
  frame?.classList.add("camera-open");
  let stream;
  function stop() {
    stream?.getTracks().forEach(track => track.stop());
    video.srcObject = null;
  }
  function close() {
    stop();
    document.removeEventListener("visibilitychange",hide);
    window.removeEventListener("pagehide",close);
    frame?.classList.remove("camera-open");
    modal.remove();
  }
  function hide() { if (document.hidden) modal.close(); }
  document.addEventListener("visibilitychange",hide);
  window.addEventListener("pagehide",close);
  modal.onclose = close;
  find("#cancelShot").onclick = () => modal.close();
  modal.showModal();

  async function start() {
    canvas.hidden = retry.hidden = use.hidden = true;
    video.hidden = snap.hidden = false;
    snap.disabled = true;
    status.textContent = "Menyiapkan kamera…";
    try {
      stream = await navigator.mediaDevices.getUserMedia({audio:false,video:{
        facingMode:{ideal:"environment"},width:{ideal:2560},height:{ideal:1920}
      }});
      if (!modal.open) return stop();
      video.srcObject = stream;
      await video.play();
      lens.style.removeProperty("--ratio");
      snap.disabled = false;
      status.textContent = "";
    } catch (err) {
      stop();
      status.textContent = err.name === "NotAllowedError" ? "Izinkan akses kamera di pengaturan perangkat atau browser." : "Kamera tidak tersedia. Periksa perangkat dan coba lagi.";
      snap.hidden = true;
      retry.textContent = "Coba lagi";
      retry.hidden = false;
    }
  }
  retry.onclick = start;
  snap.onclick = () => {
    const w = video.videoWidth, h = video.videoHeight;
    if (!w || !h || video.readyState < 2) return;
    // Match the preview's centered crop without stretching the sensor image.
    const bounds = lens.getBoundingClientRect();
    const ratio = bounds.width / bounds.height;
    const sw = Math.min(w,h*ratio), sh = Math.min(h,w/ratio);
    const scale = Math.min(1,2560/Math.max(sw,sh));
    canvas.width = Math.round(sw*scale);
    canvas.height = Math.round(sh*scale);
    canvas.getContext("2d").drawImage(video,(w-sw)/2,(h-sh)/2,sw,sh,0,0,canvas.width,canvas.height);
    lens.style.setProperty("--ratio",canvas.width/canvas.height);
    stop();
    video.hidden = snap.hidden = true;
    canvas.hidden = retry.hidden = use.hidden = false;
    retry.textContent = "Foto ulang";
    status.textContent = "";
  };
  use.onclick = async () => {
    retry.disabled = use.disabled = true;
    status.textContent = "Memproses foto…";
    const photo = await compressReceipt(canvas).catch(() => null);
    if (!modal.open) return;
    if (photo) {
      button.photo = photo;
      const img = new Image();
      img.alt = "Foto pengeluaran";
      img.onload = img.onerror = () => URL.revokeObjectURL(img.src);
      img.src = URL.createObjectURL(photo);
      button.querySelector("svg,img").replaceWith(img);
      button.querySelector("span").textContent = "Foto ulang";
      modal.close();
      return;
    }
    status.textContent = "Foto gagal diproses. Silakan foto ulang.";
    retry.disabled = use.disabled = false;
  };
  start();
}

async function compressReceipt(source) {
  const target = 350 * 1024;
  let best;
  for (const [edge, qualities] of [[2048,[.90,.83]],[1600,[.83,.78]]]) {
    const scale = Math.min(1,edge/Math.max(source.width,source.height));
    let canvas = source;
    if (scale < 1) {
      canvas = document.createElement("canvas");
      canvas.width = Math.round(source.width*scale);
      canvas.height = Math.round(source.height*scale);
      const ctx = canvas.getContext("2d");
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(source,0,0,canvas.width,canvas.height);
    }
    for (const quality of qualities) {
      const blob = await new Promise(resolve => canvas.toBlob(resolve,"image/webp",quality));
      if (!blob?.size || blob.type !== "image/webp") continue;
      if (blob.size <= target) return blob;
      if (!best || blob.size < best.size) best = blob;
    }
  }
  // Prefer readable small print over forcing every photo below the target.
  return best?.size <= 4194304 ? best : null;
}
