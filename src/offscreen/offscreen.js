/**
 * Minimal MV3 offscreen document script dedicated to reliable clipboard writes
 * on non-HTTPS (http://) target platform pages, isolated from host page CSS/JS.
 */
chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.target !== "offscreen" || message.type !== "OFFSCREEN_COPY_TEXT") {
    return false;
  }
  const text = typeof message.text === "string" ? message.text : "";
  if (!text) {
    sendResponse({ ok: false, code: "EMPTY_TEXT" });
    return false;
  }

  const ta = document.getElementById("copy-target");
  if (!(ta instanceof HTMLTextAreaElement)) {
    sendResponse({ ok: false, code: "MISSING_TEXTAREA" });
    return false;
  }

  const onCopy = (event) => {
    if (event.clipboardData) {
      event.clipboardData.setData("text/plain", text);
      event.preventDefault();
    }
  };

  window.addEventListener("copy", onCopy, { capture: true });
  let ok = false;
  try {
    ta.value = text;
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    ok = document.execCommand("copy");
  } catch {
    ok = false;
  } finally {
    window.removeEventListener("copy", onCopy, { capture: true });
    ta.value = "";
  }

  sendResponse({ ok: Boolean(ok) });
  return false;
});
