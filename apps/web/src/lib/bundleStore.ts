import { get, set, del, keys } from "idb-keyval";
import type { Bundle } from "./api";

const key = (city: string, profile: string) => `bundle:${city}:${profile}`;

export async function saveBundle(b: Bundle) {
  await set(key(b.city, b.profile), { ...b, downloaded_at: Date.now() });
}
export const loadBundle = (city: string, profile: string) => get<Bundle>(key(city, profile));
export const deleteBundle = (city: string, profile: string) => del(key(city, profile));
export async function listBundles() {
  return (await keys()).map(String).filter((k) => k.startsWith("bundle:"));
}
