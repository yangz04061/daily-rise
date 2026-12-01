import { READINGS } from "./literature.js";

const STORAGE_KEY = "daily-rise:v1";
const AUDIO_DB = "daily-rise-audio";
const TOPICS = {
  technology: "科技",
  business: "商业",
  world: "国际",
  science: "科学",
};
const VIEWS = ["dashboard", "news", "reading", "speech", "progress"];
const $ = (id) => document.getElementById(id);
const today = new Date();
const todayKey = dateKey(today);

let startupNotice = "";
let state = loadState();
let selectedReading = readingForToday();
let newsItems = [];
let newsStatus = "正在获取新闻…";
let newsError = false;
let newsRequest = 0;
let newsController = null;
let recorder = null;
let recordingStream = null;
let recordingTimer = null;
let recordingStart = 0;
let audioUrl = null;
let historyAudioUrl = null;
let currentBlob = null;
let recognition = null;
let shownTopicKey = null;
const drafts = new Map();

function freshState() {
  return {
    version: 1,
    days: {},
    savedPhrases: [],
    settings: { topic: "technology", speechSource: "reading", selectedNews: null },
  };
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return freshState();
    const data = JSON.parse(raw);
    if (
      data.version !== 1 ||
      !data.days ||
      typeof data.days !== "object" ||
      !Array.isArray(data.savedPhrases) ||
      !data.settings ||
      !Object.hasOwn(TOPICS, data.settings.topic)
    ) {
      throw new Error("Unrecognized local data");
    }
    for (const day of Object.values(data.days)) {
      if (!day || !Array.isArray(day.newsRead) || !Array.isArray(day.readingRead)) {
        throw new Error("Invalid daily record");
      }
    }
    return data;
  } catch (error) {
    console.error("Could not read local progress", error);
    startupNotice = "本地进度无法读取。继续练习会覆盖损坏的数据；也可在「成长记录」中清除。";
    return freshState();
  }
}

function saveState() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    return true;
  } catch (error) {
    console.error("Could not save local progress", error);
    showGlobal("本地进度保存失败。请检查浏览器存储空间或隐私设置。");
    return false;
  }
}

function showGlobal(message) {
  $("global-notice").textContent = message;
  $("global-notice").hidden = !message;
}

function setStatus(id, message, isError = false) {
  const element = $(id);
  element.textContent = message;
  element.hidden = !message;
  element.classList.toggle("error", isError);
}

function dateKey(date) {
  const pad = (value) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function dayEntry(key = todayKey) {
  if (!state.days[key]) {
    state.days[key] = { newsRead: [], readingRead: [], speech: null, review: null };
  }
  return state.days[key];
}

function readingForToday() {
  const selected = READINGS.find((reading) => reading.id === dayEntry().readingSelectionId);
  const ordinal = Math.floor(
    Date.UTC(today.getFullYear(), today.getMonth(), today.getDate()) / 86400000,
  );
  return selected || READINGS[ordinal % READINGS.length];
}

function completion(entry) {
  return {
    news: !!entry?.newsRead?.length,
    reading: !!entry?.readingRead?.length,
    speech: !!entry?.speech?.recordedAt &&
      entry.speech.durationSeconds >= 60 &&
      !!entry.speech.reviewedAt,
  };
}

function completedCount(entry) {
  return Object.values(completion(entry)).filter(Boolean).length;
}

function streakCount() {
  const cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (completedCount(state.days[dateKey(cursor)]) < 3) cursor.setDate(cursor.getDate() - 1);
  let count = 0;
  while (completedCount(state.days[dateKey(cursor)]) === 3) {
    count += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return count;
}

function lastSevenDays() {
  return Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate());
    date.setDate(date.getDate() - (6 - index));
    return date;
  });
}

function shortDate(value) {
  return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric" }).format(value);
}

function newsDate(value) {
  const date = new Date(value);
  return `${shortDate(date)} · ${new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit" }).format(date)}`;
}

function node(tag, className = "", text = "") {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.textContent = text;
  return element;
}

function navigate(view) {
  if (!VIEWS.includes(view)) throw new Error(`Unknown view: ${view}`);
  if (recorder?.state === "recording" && view !== "speech") {
    setStatus("record-status", "请先结束录音，再切换页面。", true);
    return;
  }
  for (const name of VIEWS) {
    $(`view-${name}`).hidden = name !== view;
  }
  document.querySelectorAll("[data-view]").forEach((button) => {
    const active = button.dataset.view === view;
    button.classList.toggle("active", active);
    if (active) button.setAttribute("aria-current", "page");
    else button.removeAttribute("aria-current");
  });
  window.scrollTo({ top: 0, behavior: "instant" });
}

function renderDashboard() {
  const entry = dayEntry();
  const done = completion(entry);
  const count = completedCount(entry);
  $("hero-progress-count").textContent = `${count}/3`;
  $("hero-progress").style.setProperty("--progress", `${Math.round((count / 3) * 100)}%`);
  $("hero-progress").setAttribute("aria-label", `今日完成 ${count} 项，共 3 项`);
  for (const task of ["news", "reading", "speech"]) {
    const badge = $(`task-${task}-status`);
    badge.textContent = done[task]
      ? "已完成"
      : task === "speech" && entry.speech?.durationSeconds >= 60 ? "待复盘" : "待开始";
    badge.classList.toggle("done", done[task]);
  }
  $("start-today").firstChild.textContent = count === 3 ? "查看成长记录 " : "开始今日练习 ";
  $("streak-count").textContent = String(streakCount());
  $("dashboard-reading-title").textContent = selectedReading.title;
  $("dashboard-reading-author").textContent = `${selectedReading.author} · ${selectedReading.genre}`;
  $("dashboard-reading-preview").textContent = selectedReading.paragraphs[0];
  document.querySelector(".feature-number").textContent =
    `${String(READINGS.indexOf(selectedReading) + 1).padStart(2, "0")} / ${String(READINGS.length).padStart(2, "0")}`;

  const dots = $("weekly-dots");
  dots.replaceChildren();
  for (const date of lastSevenDays()) {
    const countForDay = completedCount(state.days[dateKey(date)]);
    const dot = node("div", `week-dot ${countForDay === 3 ? "complete" : countForDay ? "partial" : ""}`);
    dot.setAttribute("aria-label", `${shortDate(date)} 完成 ${countForDay} 项`);
    dot.append(node("span", "", countForDay === 3 ? "✓" : countForDay ? "·" : ""));
    dot.append(node("small", "", new Intl.DateTimeFormat("zh-CN", { weekday: "short" }).format(date).slice(-1)));
    dots.append(dot);
  }
  renderDashboardNews();
}

function renderDashboardNews() {
  const list = $("dashboard-news-list");
  list.replaceChildren();
  if (!newsItems.length) {
    list.append(node("p", "empty-note", newsError ? "新闻暂时无法加载。前往新闻页查看错误并重试。" : newsStatus));
    return;
  }
  newsItems.slice(0, 3).forEach((item, index) => {
    const button = node("button", "news-preview-item");
    button.type = "button";
    button.append(node("span", "", String(index + 1).padStart(2, "0")));
    button.append(node("strong", "", item.title));
    const date = node("time", "", shortDate(new Date(item.publishedAt)));
    date.dateTime = item.publishedAt;
    button.append(date);
    button.addEventListener("click", () => navigate("news"));
    list.append(button);
  });
}

function renderNews() {
  document.querySelectorAll("[data-topic]").forEach((button) => {
    const active = button.dataset.topic === state.settings.topic;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  setStatus("news-status", newsStatus, newsError);
  const list = $("news-list");
  list.replaceChildren();
  for (const item of newsItems) {
    const card = $("news-card-template").content.firstElementChild.cloneNode(true);
    const read = dayEntry().newsRead.includes(item.url);
    card.classList.toggle("read", read);
    card.querySelector(".news-category").textContent = `${TOPICS[state.settings.topic]} · BBC NEWS`;
    const time = card.querySelector(".news-date");
    time.textContent = newsDate(item.publishedAt);
    time.dateTime = item.publishedAt;
    card.querySelector(".news-headline").textContent = item.title;
    card.querySelector(".news-summary").textContent = item.summary;
    card.querySelector("a").href = item.url;
    const mark = card.querySelector(".mark-news");
    mark.textContent = read ? "已读 ✓" : "标为已读";
    mark.disabled = read;
    mark.setAttribute("aria-label", `${read ? "已读" : "标为已读"}：${item.title}`);
    mark.addEventListener("click", () => {
      dayEntry().newsRead.push(item.url);
      saveState();
      renderNews();
      renderDashboard();
      renderProgress();
    });
    card.querySelector(".use-news").addEventListener("click", () => {
      state.settings.selectedNews = item;
      state.settings.speechSource = "news";
      saveState();
      renderSpeech();
      navigate("speech");
    });
    list.append(card);
  }
}

async function loadNews(topic, refresh = false) {
  newsController?.abort();
  const controller = new AbortController();
  newsController = controller;
  const request = ++newsRequest;
  const timeout = setTimeout(() => controller.abort(), 12000);
  newsItems = [];
  newsError = false;
  newsStatus = "正在获取新闻…";
  renderNews();
  renderDashboardNews();
  try {
    const query = new URLSearchParams({ topic });
    if (refresh) query.set("refresh", "1");
    const response = await fetch(`/api/news?${query}`, { signal: controller.signal, cache: "no-store" });
    const payload = await response.json();
    if (!response.ok) throw new Error(payload.error || `新闻接口返回 ${response.status}`);
    if (!Array.isArray(payload.items) || !payload.items.length) {
      throw new Error("新闻接口未返回有效内容。");
    }
    if (request !== newsRequest) return;
    newsItems = payload.items;
    newsStatus = `${TOPICS[topic]} · BBC News RSS · ${newsItems.length} 条带原文链接的新闻`;
  } catch (error) {
    if (request !== newsRequest) return;
    console.error("Could not load news", error);
    newsError = true;
    newsStatus = controller.signal.aborted
      ? "新闻请求超时，请检查网络后重试。"
      : error instanceof TypeError
        ? "无法连接新闻服务。请确认本地服务仍在运行，并检查网络后重试。"
        : error instanceof SyntaxError
          ? "新闻服务返回了无法解析的内容，请稍后重试。"
          : `新闻加载失败：${error instanceof Error ? error.message : "未知错误"}`;
  } finally {
    clearTimeout(timeout);
    if (request === newsRequest) {
      newsController = null;
      renderNews();
      renderDashboardNews();
    }
  }
}

function renderReading() {
  const library = $("reading-library");
  library.replaceChildren();
  READINGS.forEach((reading, index) => {
    const button = node("button", `book-choice ${reading.id === selectedReading.id ? "active" : ""}`);
    button.type = "button";
    button.setAttribute("aria-pressed", String(reading.id === selectedReading.id));
    button.append(node("span", "book-number", String(index + 1).padStart(2, "0")));
    const details = node("span");
    details.append(node("strong", "", reading.title));
    details.append(node("small", "", `${reading.author} · ${reading.level}`));
    button.append(details);
    button.addEventListener("click", () => selectReading(reading));
    library.append(button);
  });
  $("reading-title").textContent = selectedReading.title;
  $("reading-genre").textContent = selectedReading.genre;
  $("reading-level").textContent = selectedReading.level;
  $("reading-meta").textContent = `${selectedReading.chapter} · ${selectedReading.author} · ${selectedReading.year}`;
  const excerpt = $("reading-excerpt");
  excerpt.replaceChildren(...selectedReading.paragraphs.map((text) => node("p", "", text)));
  $("reading-source-prefix").textContent =
    selectedReading.id === "fox-grapes"
      ? "改写自经典寓言："
      : selectedReading.id === "alice-rabbit"
        ? "公版文学选段（有删节）："
        : "公版文学选段：";
  $("reading-source").textContent = `${selectedReading.sourceLabel} ↗`;
  $("reading-source").href = selectedReading.sourceUrl;
  $("reading-question").textContent = `${selectedReading.questionZh}  ${selectedReading.question}`;
  const glossary = $("reading-glossary");
  glossary.replaceChildren();
  for (const [word, meaning] of selectedReading.glossary) {
    const chip = node("span");
    chip.append(node("strong", "", word));
    chip.append(document.createTextNode(meaning));
    glossary.append(chip);
  }
  const completed = dayEntry().readingRead.includes(selectedReading.id);
  $("complete-reading").textContent = completed ? "已完成这篇 ✓" : "完成阅读";
  $("complete-reading").disabled = completed;
}

function selectReading(reading) {
  selectedReading = reading;
  dayEntry().readingSelectionId = reading.id;
  saveState();
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  $("read-aloud").textContent = "朗读选段";
  setStatus("reading-status", "");
  renderReading();
  renderDashboard();
  renderSpeech();
}

function currentTopicKey() {
  return state.settings.speechSource === "news"
    ? `news:${state.settings.selectedNews?.url || "none"}`
    : `reading:${selectedReading.id}`;
}

function renderSpeech() {
  const mode = state.settings.speechSource;
  const selectedNews = state.settings.selectedNews;
  document.querySelectorAll("[data-speech-source]").forEach((button) => {
    const active = button.dataset.speechSource === mode;
    button.classList.toggle("active", active);
    button.setAttribute("aria-pressed", String(active));
  });
  if (mode === "news" && selectedNews) {
    $("speech-source").textContent = `BBC NEWS · ${shortDate(new Date(selectedNews.publishedAt))}`;
    $("speech-topic").textContent = selectedNews.title;
    $("speech-question").textContent = `${selectedNews.summary}  先概括新闻，再说说你为何关心它。`;
  } else if (mode === "news") {
    $("speech-source").textContent = "等待选择新闻";
    $("speech-topic").textContent = "先找一则你感兴趣的新闻";
    $("speech-question").textContent = "前往新闻页，点击「以此演讲」，再回来录制你的观点。";
  } else {
    $("speech-source").textContent = `文学 · ${selectedReading.author}`;
    $("speech-topic").textContent = selectedReading.question;
    $("speech-question").textContent = selectedReading.questionZh;
  }
  const nextKey = currentTopicKey();
  if (shownTopicKey !== nextKey) {
    if (shownTopicKey) drafts.set(shownTopicKey, $("transcript").value);
    const review = dayEntry().review;
    const matchesReview = review?.topicKey === nextKey;
    $("transcript").value = drafts.has(nextKey)
      ? drafts.get(nextKey)
      : matchesReview ? review.transcript : "";
    $("feedback").hidden = true;
    setStatus("transcript-status", "");
    if (matchesReview && $("transcript").value === review.transcript) {
      analyzeSpeech(review.transcript, false);
    }
    shownTopicKey = nextKey;
  }
  $("recorded-topic").textContent = dayEntry().speech
    ? `这段录音的题目：${dayEntry().speech.topic}`
    : "";
}

function renderProgress() {
  const entry = dayEntry();
  $("stat-today").textContent = `${completedCount(entry)}/3`;
  $("stat-streak").firstChild.textContent = `${streakCount()} `;
  $("stat-speeches").firstChild.textContent =
    `${Object.values(state.days).filter((day) => day.speech?.durationSeconds >= 60).length} `;
  const week = $("week-grid");
  week.replaceChildren();
  for (const date of lastSevenDays()) {
    const count = completedCount(state.days[dateKey(date)]);
    const day = node("div", `week-day ${count === 3 ? "complete" : count ? "partial" : ""}`);
    day.setAttribute("aria-label", `${shortDate(date)} 完成 ${count} 项`);
    day.append(node("span", "week-circle", count === 3 ? "✓" : count ? String(count) : "·"));
    day.append(node("span", "", new Intl.DateTimeFormat("zh-CN", { weekday: "short" }).format(date)));
    week.append(day);
  }
  const phrases = $("saved-phrases");
  phrases.replaceChildren();
  if (!state.savedPhrases.length) {
    phrases.append(node("p", "empty-note", "还没有收藏的句子。阅读时选中喜欢的一句，点击「收藏选中句子」。"));
  }
  for (const phrase of [...state.savedPhrases].reverse()) {
    const item = node("div", "saved-phrase");
    const copy = node("div");
    copy.append(node("p", "", `“${phrase.text}”`));
    copy.append(node("small", "", `${READINGS.find((reading) => reading.id === phrase.readingId)?.title || "文学阅读"} · ${phrase.savedAt}`));
    const remove = node("button", "", "删除");
    remove.type = "button";
    remove.setAttribute("aria-label", `删除收藏：${phrase.text}`);
    remove.addEventListener("click", () => {
      state.savedPhrases = state.savedPhrases.filter((saved) => saved.id !== phrase.id);
      saveState();
      renderProgress();
    });
    item.append(copy, remove);
    phrases.append(item);
  }
  const history = $("speech-history");
  history.replaceChildren();
  const days = Object.entries(state.days)
    .filter(([, day]) => !!day.speech?.recordedAt)
    .sort(([a], [b]) => b.localeCompare(a));
  if (!days.length) history.append(node("p", "empty-note", "还没有演讲记录。完成第一次录音，就从这里开始回听。"));
  for (const [key, day] of days) {
    const row = node("div", "history-row");
    const details = node("div");
    details.append(node("strong", "", `${key} · ${formatDuration(day.speech.durationSeconds)}`));
    const stage = day.speech.durationSeconds < 60
      ? "未达 1 分钟"
      : day.speech.reviewedAt ? "已复盘" : "待复盘";
    details.append(node("small", "", `${day.speech.topic || "英语演讲"} · ${stage}`));
    row.append(details);
    if (day.speech.audioSaved) {
      const replay = node("button", "", "回放");
      replay.type = "button";
      replay.addEventListener("click", () => replayHistory(key));
      row.append(replay);
    } else {
      row.append(node("small", "", "录音未保存或已删除"));
    }
    history.append(row);
  }
}

function formatDuration(seconds) {
  const value = Math.max(0, Math.floor(seconds || 0));
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function recordingHint(speech) {
  if (!speech) return "准备好就开始";
  if (!speech.audioSaved) return speech.reviewedAt ? "练习已记录，录音未保留" : "录音未保存或已删除";
  if (speech.durationSeconds < 60) return "短练习，尚未完成";
  return speech.reviewedAt ? "今日已完成练习" : "录音完成，记得复盘";
}

function openAudioDb() {
  return new Promise((resolve, reject) => {
    if (!("indexedDB" in window)) {
      reject(new Error("当前浏览器不支持录音存储"));
      return;
    }
    const request = indexedDB.open(AUDIO_DB, 1);
    request.onupgradeneeded = () => request.result.createObjectStore("recordings");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function audioStore(mode, operation) {
  const db = await openAudioDb();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("recordings", mode);
    const request = operation(transaction.objectStore("recordings"));
    let result;
    request.onsuccess = () => { result = request.result; };
    transaction.oncomplete = () => {
      db.close();
      resolve(result);
    };
    transaction.onabort = () => {
      db.close();
      reject(transaction.error || new Error("录音存储失败"));
    };
  });
}

function setAudioPlayer(blob) {
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  audioUrl = URL.createObjectURL(blob);
  $("audio-playback").src = audioUrl;
  $("download-audio").href = audioUrl;
  const suffix = blob.type.includes("mp4") ? "m4a" : blob.type.includes("ogg") ? "ogg" : "webm";
  $("download-audio").download = `daily-rise-${todayKey}.${suffix}`;
  $("audio-panel").hidden = false;
}

async function restoreAudio() {
  const speech = dayEntry().speech;
  if (!speech) return;
  $("record-time").textContent = formatDuration(speech.durationSeconds);
  $("record-hint").textContent = recordingHint(speech);
  $("record-label").textContent = "重新录音";
  if (!speech.audioSaved) return;
  try {
    const blob = await audioStore("readonly", (store) => store.get(todayKey));
    if (!blob) throw new Error("录音文件不存在");
    currentBlob = blob;
    setAudioPlayer(blob);
  } catch (error) {
    console.error("Could not restore recording", error);
    setStatus("record-status", `无法读取今日录音：${error.message}`, true);
  }
}

function stopTracks() {
  recordingStream?.getTracks().forEach((track) => track.stop());
  recordingStream = null;
}

function updateClock() {
  $("record-time").textContent = formatDuration((performance.now() - recordingStart) / 1000);
}

async function toggleRecording() {
  if (recorder?.state === "recording") {
    $("record-button").disabled = true;
    recorder.stop();
    return;
  }
  if (state.settings.speechSource === "news" && !state.settings.selectedNews) {
    setStatus("record-status", "请先从新闻页选择一则新闻，再开始录音。", true);
    return;
  }
  if (
    dayEntry().speech?.reviewedAt &&
    !window.confirm("重新录音会覆盖今日录音，并需要重新完成表达复盘。确定继续吗？")
  ) return;
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    setStatus("record-status", "当前浏览器无法录音。请使用支持麦克风的浏览器，并通过本机地址打开应用。", true);
    return;
  }
  $("record-button").disabled = true;
  try {
    recordingStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const chunks = [];
    const activeRecorder = new MediaRecorder(recordingStream);
    let failed = false;
    const recordedTopic = $("speech-topic").textContent;
    const recordedTopicKey = currentTopicKey();
    recorder = activeRecorder;
    activeRecorder.ondataavailable = (event) => {
      if (event.data.size) chunks.push(event.data);
    };
    activeRecorder.onerror = (event) => {
      failed = true;
      console.error("Recording failed", event.error);
      setStatus("record-status", `录音失败：${event.error?.message || "设备发生错误"}`, true);
    };
    activeRecorder.onstop = async () => {
      clearInterval(recordingTimer);
      stopTracks();
      document.querySelectorAll("[data-speech-source]").forEach((button) => { button.disabled = false; });
      $("record-button").classList.remove("recording");
      $("record-label").textContent = "重新录音";
      if (failed) {
        $("record-hint").textContent = "录音失败，请重试";
        $("record-button").disabled = false;
        return;
      }
      const blob = new Blob(chunks, { type: activeRecorder.mimeType || "audio/webm" });
      if (!blob.size) {
        setStatus("record-status", "没有录到声音，请检查麦克风后重试。", true);
        $("record-button").disabled = false;
        return;
      }
      const durationSeconds = Math.max(1, Math.floor((performance.now() - recordingStart) / 1000));
      currentBlob = blob;
      setAudioPlayer(blob);
      $("record-time").textContent = formatDuration(durationSeconds);
      let saved = false;
      try {
        await audioStore("readwrite", (store) => store.put(blob, todayKey));
        saved = true;
      } catch (error) {
        console.error("Could not save recording", error);
        setStatus("record-status", `录音未能保存到浏览器：${error.message}。请立即下载录音。`, true);
      }
      dayEntry().speech = {
        recordedAt: new Date().toISOString(),
        durationSeconds,
        topic: recordedTopic,
        topicKey: recordedTopicKey,
        audioSaved: saved,
      };
      saveState();
      $("record-hint").textContent = recordingHint(dayEntry().speech);
      if (saved) {
        setStatus("record-status", durationSeconds >= 60
          ? "录音已保存。完成下方的表达复盘后，今日演讲任务才算完成。"
          : `短录音已保存，还差 ${60 - durationSeconds} 秒达到今日演讲目标；请重新录音。`);
      }
      $("record-button").disabled = false;
      renderSpeech();
      renderDashboard();
      renderProgress();
    };
    activeRecorder.start();
    document.querySelectorAll("[data-speech-source]").forEach((button) => { button.disabled = true; });
    recordingStart = performance.now();
    recordingTimer = setInterval(updateClock, 250);
    $("record-time").textContent = "00:00";
    $("record-hint").textContent = "正在录音";
    $("record-label").textContent = "结束录音";
    $("record-button").classList.add("recording");
    $("record-button").disabled = false;
    setStatus("record-status", "录音中，完成后点击「结束录音」。");
  } catch (error) {
    stopTracks();
    document.querySelectorAll("[data-speech-source]").forEach((button) => { button.disabled = false; });
    $("record-button").disabled = false;
    console.error("Microphone unavailable", error);
    setStatus("record-status", `无法使用麦克风：${error.message}。请检查浏览器权限。`, true);
  }
}

async function deleteTodayAudio() {
  if (!window.confirm("确定删除今日录音吗？文字进度会保留。")) return;
  try {
    if (dayEntry().speech?.audioSaved) {
      await audioStore("readwrite", (store) => store.delete(todayKey));
      dayEntry().speech.audioSaved = false;
      saveState();
    }
    currentBlob = null;
    $("audio-playback").removeAttribute("src");
    $("audio-playback").load();
    $("audio-panel").hidden = true;
    $("record-hint").textContent = recordingHint(dayEntry().speech);
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    audioUrl = null;
    $("history-audio").removeAttribute("src");
    $("history-audio").load();
    $("history-audio").hidden = true;
    if (historyAudioUrl) URL.revokeObjectURL(historyAudioUrl);
    historyAudioUrl = null;
    renderProgress();
    setStatus("record-status", "今日录音已删除；演讲练习记录仍然保留。");
  } catch (error) {
    console.error("Could not delete recording", error);
    setStatus("record-status", `删除录音失败：${error.message}`, true);
  }
}

async function replayHistory(key) {
  try {
    const blob = await audioStore("readonly", (store) => store.get(key));
    if (!blob) throw new Error("录音文件不存在");
    if (historyAudioUrl) URL.revokeObjectURL(historyAudioUrl);
    historyAudioUrl = URL.createObjectURL(blob);
    $("history-audio").src = historyAudioUrl;
    $("history-audio").hidden = false;
    setStatus("progress-status", `已载入 ${key} 的录音，点击播放器开始回听。`);
  } catch (error) {
    console.error("Could not replay recording", error);
    setStatus("progress-status", `回放失败：${error.message}`, true);
  }
}

function analyzeSpeech(text, persist = true) {
  const transcript = text.trim().replace(/\s+/g, " ");
  const words = transcript.match(/[A-Za-z]+(?:['’-][A-Za-z]+)*/g) || [];
  if (words.length < 5) {
    setStatus("transcript-status", "请至少输入一句完整的英文表达，再查看建议。", true);
    return;
  }
  const checks = [
    { pattern: /\b(?:i think|i believe|i feel|in my opinion|my view is)\b/i, tip: "先用 I think… 或 In my opinion… 明确你的观点。" },
    { pattern: /\b(?:because|since|one reason|the reason is)\b/i, tip: "加一句 because…，解释为什么这样想。" },
    { pattern: /\b(?:for example|for instance|such as)\b/i, tip: "用 for example… 加入一个具体例子。" },
    { pattern: /\b(?:in conclusion|to sum up|overall|finally)\b/i, tip: "最后用 In conclusion… 简短收束观点。" },
  ];
  const matched = checks.filter((check) => check.pattern.test(transcript)).length;
  const tips = checks.filter((check) => !check.pattern.test(transcript)).map((check) => check.tip);
  if (words.length < 40) tips.push("如果想让内容更充实，可以再补充一个原因或亲身经历。");
  if (!tips.length) tips.push("结构已经比较完整。下次试着换一种开场，让听众更想继续听。");
  const feedback = $("feedback");
  feedback.replaceChildren();
  feedback.append(node("h3", "", "你的表达建议"));
  const stats = node("div", "feedback-stats");
  stats.append(node("span", "", `${words.length} 个英文单词`));
  stats.append(node("span", "", `涵盖 ${matched}/4 个表达环节`));
  const speech = dayEntry().speech;
  const seconds = speech?.topicKey === currentTopicKey()
    ? speech.durationSeconds
    : undefined;
  if (seconds >= 15) stats.append(node("span", "", `约 ${Math.round((words.length * 60) / seconds)} 词/分钟（估算）`));
  feedback.append(stats);
  const list = node("ul");
  tips.forEach((tip) => list.append(node("li", "", tip)));
  feedback.append(list);
  feedback.append(node("p", "", "这些建议仅检查文字结构，不代表语法、发音或口音评分。"));
  feedback.hidden = false;
  setStatus("transcript-status", persist ? "本次文字复盘已保存在当前浏览器。" : "");
  if (persist) {
    const reviewedAt = new Date().toISOString();
    dayEntry().review = { transcript, topicKey: currentTopicKey(), reviewedAt };
    if (speech?.durationSeconds >= 60 && speech.topicKey === currentTopicKey()) {
      speech.reviewedAt = reviewedAt;
      $("record-hint").textContent = recordingHint(speech);
    }
    saveState();
    renderDashboard();
    renderProgress();
  }
}

function startRecognition() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    setStatus("transcript-status", "当前浏览器不支持语音转写，请手动输入。", true);
    return;
  }
  if (recognition) {
    recognition.stop();
    return;
  }
  recognition = new Recognition();
  recognition.lang = "en-US";
  recognition.continuous = true;
  recognition.interimResults = false;
  $("recognize-button").textContent = "结束转写";
  recognition.onresult = (event) => {
    const newText = Array.from(event.results)
      .slice(event.resultIndex)
      .filter((result) => result.isFinal)
      .map((result) => result[0].transcript)
      .join(" ");
    $("transcript").value = [$("transcript").value.trim(), newText].filter(Boolean).join(" ");
  };
  recognition.onerror = (event) => {
    console.error("Speech recognition failed", event.error);
    setStatus("transcript-status", `语音转写失败：${event.error}。仍可手动输入。`, true);
  };
  recognition.onend = () => {
    recognition = null;
    $("recognize-button").textContent = "语音转写";
  };
  try {
    recognition.start();
    setStatus("transcript-status", "转写已启动。它可能使用浏览器厂商的在线服务；完成后点击「结束转写」。");
  } catch (error) {
    recognition = null;
    $("recognize-button").textContent = "语音转写";
    console.error("Could not start speech recognition", error);
    setStatus("transcript-status", `无法开始语音转写：${error.message}`, true);
  }
}

async function clearLocalData() {
  if (!window.confirm("确定清除全部练习进度、收藏和录音吗？此操作无法撤销。")) return;
  try {
    if ("indexedDB" in window) {
      await new Promise((resolve, reject) => {
        const request = indexedDB.deleteDatabase(AUDIO_DB);
        request.onsuccess = resolve;
        request.onerror = () => reject(request.error);
        request.onblocked = () => reject(new Error("录音数据库仍被占用，请关闭其他页面后重试"));
      });
    }
    localStorage.removeItem(STORAGE_KEY);
    state = freshState();
    selectedReading = readingForToday();
    drafts.clear();
    shownTopicKey = null;
    $("transcript").value = "";
    $("feedback").hidden = true;
    $("audio-panel").hidden = true;
    $("history-audio").hidden = true;
    $("audio-playback").removeAttribute("src");
    $("audio-playback").load();
    $("history-audio").removeAttribute("src");
    $("history-audio").load();
    if (audioUrl) URL.revokeObjectURL(audioUrl);
    if (historyAudioUrl) URL.revokeObjectURL(historyAudioUrl);
    audioUrl = null;
    historyAudioUrl = null;
    currentBlob = null;
    $("record-time").textContent = "00:00";
    $("record-hint").textContent = recordingHint(null);
    $("record-label").textContent = "开始录音";
    setStatus("record-status", "");
    setStatus("reading-status", "");
    setStatus("transcript-status", "");
    newsItems = [];
    newsStatus = "正在获取新闻…";
    newsError = false;
    renderAll();
    setStatus("progress-status", "全部本地记录已清除。");
    loadNews(state.settings.topic);
  } catch (error) {
    console.error("Could not clear local data", error);
    setStatus("progress-status", `清除失败：${error.message}`, true);
  }
}

function renderAll() {
  renderDashboard();
  renderNews();
  renderReading();
  renderSpeech();
  renderProgress();
}

document.querySelectorAll("[data-view]").forEach((button) => {
  button.addEventListener("click", () => navigate(button.dataset.view));
});
document.querySelectorAll("[data-jump]").forEach((button) => {
  button.addEventListener("click", () => navigate(button.dataset.jump));
});
$("start-today").addEventListener("click", () => {
  const done = completion(dayEntry());
  navigate(!done.news ? "news" : !done.reading ? "reading" : !done.speech ? "speech" : "progress");
});
document.querySelectorAll("[data-topic]").forEach((button) => {
  button.addEventListener("click", () => {
    if (state.settings.topic === button.dataset.topic) return;
    state.settings.topic = button.dataset.topic;
    saveState();
    loadNews(button.dataset.topic);
  });
});
$("refresh-news").addEventListener("click", () => loadNews(state.settings.topic, true));
$("read-aloud").addEventListener("click", () => {
  if (!("speechSynthesis" in window)) {
    setStatus("reading-status", "当前浏览器不支持朗读功能。", true);
    return;
  }
  if (speechSynthesis.speaking) {
    speechSynthesis.cancel();
    $("read-aloud").textContent = "朗读选段";
    return;
  }
  const utterance = new SpeechSynthesisUtterance(selectedReading.paragraphs.join(" "));
  utterance.lang = "en-US";
  utterance.rate = 0.88;
  utterance.onend = () => { $("read-aloud").textContent = "朗读选段"; };
  utterance.onerror = (event) => {
    $("read-aloud").textContent = "朗读选段";
    setStatus("reading-status", `朗读失败：${event.error}`, true);
  };
  speechSynthesis.speak(utterance);
  $("read-aloud").textContent = "停止朗读";
  setStatus("reading-status", "正在朗读英文选段。");
});
$("save-selection").addEventListener("click", () => {
  const selection = window.getSelection();
  const excerpt = $("reading-excerpt");
  if (
    !selection ||
    !selection.rangeCount ||
    !excerpt.contains(selection.anchorNode) ||
    !excerpt.contains(selection.focusNode)
  ) {
    setStatus("reading-status", "请先在英文原文中选中想收藏的句子。", true);
    return;
  }
  const text = selection.toString().trim().replace(/\s+/g, " ");
  if (!text || text.length > 200) {
    setStatus("reading-status", "请选择不超过 200 个字符的一句话。", true);
    return;
  }
  if (state.savedPhrases.some((phrase) => phrase.text === text && phrase.readingId === selectedReading.id)) {
    setStatus("reading-status", "这句话已经收藏过了。");
    return;
  }
  state.savedPhrases.push({
    id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
    text,
    readingId: selectedReading.id,
    savedAt: todayKey,
  });
  saveState();
  renderProgress();
  setStatus("reading-status", "句子已收藏，可在「成长记录」中查看。");
});
$("complete-reading").addEventListener("click", () => {
  dayEntry().readingRead.push(selectedReading.id);
  saveState();
  renderReading();
  renderDashboard();
  renderProgress();
  setStatus("reading-status", "今天的文学阅读完成了。试着用英语回答下方的问题吧！");
});
$("speak-about-reading").addEventListener("click", () => {
  state.settings.speechSource = "reading";
  saveState();
  renderSpeech();
  navigate("speech");
});
document.querySelectorAll("[data-speech-source]").forEach((button) => {
  button.addEventListener("click", () => {
    state.settings.speechSource = button.dataset.speechSource;
    saveState();
    renderSpeech();
  });
});
$("record-button").addEventListener("click", toggleRecording);
$("delete-audio").addEventListener("click", deleteTodayAudio);
$("recognize-button").addEventListener("click", startRecognition);
$("analyze-button").addEventListener("click", () => analyzeSpeech($("transcript").value));
$("clear-data").addEventListener("click", clearLocalData);

$("today-weekday").textContent = new Intl.DateTimeFormat("zh-CN", { weekday: "long" }).format(today);
$("today-date").textContent = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric" }).format(today);
$("today-date").dateTime = todayKey;
if (!(window.SpeechRecognition || window.webkitSpeechRecognition)) {
  $("recognize-button").disabled = true;
  $("recognize-button").title = "此浏览器不支持语音转写，请手动输入";
}
renderAll();
if (startupNotice) showGlobal(startupNotice);
restoreAudio();
loadNews(state.settings.topic);
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/service-worker.js").catch((error) => {
    console.error("Offline support unavailable", error);
    showGlobal("离线缓存未启用；联网时仍可正常练习。");
  });
}
