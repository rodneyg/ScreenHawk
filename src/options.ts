import { DEFAULT_MODEL, readSettings } from './settings';

const form = document.querySelector<HTMLFormElement>('form')!;
const key = document.querySelector<HTMLInputElement>('#api-key')!;
const model = document.querySelector<HTMLInputElement>('#model')!;
const status = document.querySelector<HTMLElement>('#status')!;
const setup = document.querySelector<HTMLElement>('#setup');
const keyNext = document.querySelector<HTMLElement>('#key-next');
const savedMessage = 'Settings saved on this device. Go back to the page and submit your question or draft. If that window is closed, choose Select area or Draft for field again.';

function showKeyGuidance(hasKey: boolean) {
  if (setup) {
    setup.textContent = hasKey
      ? 'This key and model are used for area questions and field drafts.'
      : 'Paste an OpenAI API key to ask about a page area or draft field text.';
  }
  if (keyNext) keyNext.hidden = hasKey;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const inputs = form.querySelector<HTMLFieldSetElement>('fieldset')!;
  inputs.disabled = true;
  try {
    const apiKey = key.value.trim();
    await chrome.storage.local.set({ apiKey, model: model.value.trim() || DEFAULT_MODEL });
    showKeyGuidance(apiKey.length > 0);
    status.textContent = savedMessage;
  } catch {
    status.textContent = 'Could not save settings. Try again.';
  } finally {
    inputs.disabled = false;
  }
});

async function load() {
  try {
    await chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' });
    const saved = await readSettings();
    key.value = saved.apiKey;
    model.value = saved.model;
    showKeyGuidance(saved.apiKey.length > 0);
    form.querySelector<HTMLFieldSetElement>('fieldset')!.disabled = false;
  } catch {
    status.textContent = 'Could not read settings. Reopen this page to try again.';
  }
}

void load();
