import { readSettings } from './settings';

export async function shouldShowOnboarding(): Promise<boolean> {
  const { apiKey } = await readSettings();
  return apiKey.length === 0;
}
