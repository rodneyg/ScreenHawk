import { readHistory, type HistoryEntry } from './history';
import { shouldShowOnboarding } from './onboarding';

const setup = document.querySelector<HTMLElement>('#setup');
const setupCopy = 'Add an OpenAI API key in Settings before your first answer or draft. A ChatGPT subscription does not include an API key.';

void shouldShowOnboarding().then((show) => {
  if (!setup) return;
  setup.hidden = !show;
  if (show) setup.textContent = setupCopy;
}).catch(() => {
  if (!setup) return;
  setup.hidden = false;
  setup.textContent = 'Could not check for a saved API key. Open Settings and try again.';
});

const capture = document.querySelector<HTMLButtonElement>('#capture')!;
const draft = document.querySelector<HTMLButtonElement>('#draft')!;
const wand = document.querySelector<HTMLButtonElement>('#wand')!;
const status = document.querySelector<HTMLElement>('#status')!;
const statusSettings = document.querySelector<HTMLButtonElement>('#status-settings');
const historyList = document.querySelector<HTMLUListElement>('#history-list')!;
const historyStatus = document.querySelector<HTMLElement>('#history-status')!;

capture.addEventListener('click', () => void start('startCapture'));
draft.addEventListener('click', () => void start('startFormDraft'));

wand.addEventListener('click', () => void start('activateMagicWand'));

async function openSettings() {
  try {
    await chrome.runtime.openOptionsPage();
    window.close();
  } catch {
    status.textContent = 'Could not open settings. Try again.';
  }
}

async function start(action: 'startCapture' | 'startFormDraft' | 'activateMagicWand') {
  capture.disabled = true;
  draft.disabled = true;
  wand.disabled = true;
  status.textContent = '';
  if (statusSettings) statusSettings.hidden = true;
  try {
    const result = await chrome.runtime.sendMessage({ action });
    if (result.ok) {
      window.close();
      return;
    }
    status.textContent = result.message;
    if (statusSettings) statusSettings.hidden = !result.showOptions;
  } catch {
    status.textContent = 'Could not start ScreenHawk. Try again.';
    if (statusSettings) statusSettings.hidden = true;
  } finally {
    capture.disabled = false;
    draft.disabled = false;
    wand.disabled = false;
  }
}

document.querySelector('#settings')!.addEventListener('click', (event) => {
  event.preventDefault();
  void openSettings();
});
statusSettings?.addEventListener('click', () => void openSettings());

function renderEntry(entry: HistoryEntry) {
  const row = document.createElement('li');
  const details = document.createElement('details');
  const summary = document.createElement('summary');
  const prompt = document.createElement('span');
  prompt.className = 'history-prompt';
  prompt.textContent = entry.prompt;
  summary.append(prompt);

  const preview = document.createElement('div');
  preview.className = 'history-preview';
  const thumbnail = document.createElement('img');
  thumbnail.src = entry.thumbnail;
  thumbnail.alt = 'Selected area';
  const time = document.createElement('time');
  const date = new Date(entry.timestamp);
  time.dateTime = date.toISOString();
  time.textContent = date.toLocaleString();
  preview.append(thumbnail, time);

  const answer = document.createElement('p');
  answer.className = 'history-answer';
  answer.textContent = entry.answer;
  const remove = document.createElement('button');
  remove.className = 'history-delete';
  remove.type = 'button';
  remove.textContent = 'Delete entry';
  remove.setAttribute('aria-label', `Delete entry: ${entry.prompt}`);
  remove.addEventListener('click', async () => {
    remove.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({ action: 'deleteInteraction', id: entry.id });
      if (!result?.ok) throw new Error('Delete failed');
      const next = row.nextElementSibling ?? row.previousElementSibling;
      row.remove();
      clear.disabled = !historyList.children.length;
      historyStatus.textContent = historyList.children.length ? 'Entry deleted.' : 'No saved interactions.';
      (next?.querySelector('summary') ?? capture).focus();
    } catch {
      historyStatus.textContent = 'Could not delete this entry. Try again.';
      remove.disabled = false;
    }
  });
  const viewer = document.createElement('a');
  viewer.href = `interaction-viewer.html?id=${encodeURIComponent(entry.id)}`;
  viewer.target = '_blank';
  viewer.textContent = 'Open details';
  viewer.setAttribute('aria-label', `Open details: ${entry.prompt} (opens in a new tab)`);
  details.append(summary, answer, viewer, remove);
  row.append(preview, details);
  return row;
}

const clear = document.querySelector<HTMLButtonElement>('#clear-history')!;
clear.addEventListener('click', async () => {
  if (!confirm('Delete all saved interactions?')) return;
  clear.disabled = true;
  try {
    const result = await chrome.runtime.sendMessage({ action: 'clearHistory' });
    if (!result?.ok) throw new Error('Clear failed');
    historyList.replaceChildren();
    historyStatus.textContent = 'No saved interactions.';
    capture.focus();
  } catch {
    historyStatus.textContent = 'Could not clear history. Try again.';
    clear.disabled = false;
  }
});

void readHistory().then((entries) => {
  historyList.replaceChildren(...entries.map(renderEntry));
  clear.disabled = !entries.length;
  historyStatus.textContent = entries.length ? '' : 'No saved interactions.';
}).catch(() => {
  historyStatus.textContent = 'Could not load history. Reopen the popup to try again.';
});
