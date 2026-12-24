import { getCollection, type CollectionEntry } from "astro:content";

export const PARTS = ["Foundations", "The mechanism", "Evidence", "Context", "In practice", "Reference"];

export async function docsInOrder(): Promise<CollectionEntry<"docs">[]> {
  const all = await getCollection("docs");
  return all.sort((a, b) => a.data.order - b.data.order);
}
