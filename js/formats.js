// CBZ support built on the first-party zip reader. A CBZ is a zip of page
// images, optionally with ComicInfo.xml metadata. CBR is a different
// archive format and is refused honestly by classifyFile.
import { parseZipEntries, extractEntry } from './epub.js?v=0.2.0';

const IMAGE_TYPES = new Map([
  ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'], ['png', 'image/png'],
  ['gif', 'image/gif'], ['webp', 'image/webp'], ['avif', 'image/avif'],
  ['bmp', 'image/bmp'],
]);

export function naturalCompare(a, b) {
  return String(a).localeCompare(String(b), undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}

export function cbzPageEntries(entries) {
  return [...entries.values()]
    .filter((entry) => {
      const name = entry.name.replace(/\\/g, '/');
      const base = name.split('/').pop();
      const ext = base.split('.').pop().toLowerCase();
      return IMAGE_TYPES.has(ext) && !base.startsWith('.') &&
        !name.toLowerCase().includes('__macosx/');
    })
    .sort((a, b) => naturalCompare(a.name, b.name));
}

function xmlText(xml, tag) {
  const match = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(xml || '');
  return match ? match[1].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() : '';
}

export function parseComicInfo(xml) {
  return {
    title: xmlText(xml, 'Title'),
    author: xmlText(xml, 'Writer') || xmlText(xml, 'Penciller'),
    series: xmlText(xml, 'Series'),
    language: xmlText(xml, 'LanguageISO'),
  };
}

export class CbzBook {
  constructor(buffer, entries, pages, metadata) {
    this.buffer = buffer;
    this.entries = entries;
    this.pages = pages;
    this.metadata = metadata;
    this.blobUrls = [];
  }

  static async open(buffer) {
    const entries = parseZipEntries(buffer);
    const pages = cbzPageEntries(entries);
    if (!pages.length) throw new Error('CBZ archive contains no page images.');
    let metadata = { title: '', author: '', series: '', language: '' };
    const infoEntry = [...entries.values()]
      .find((entry) => entry.name.split('/').pop().toLowerCase() === 'comicinfo.xml');
    if (infoEntry) {
      try {
        const xml = new TextDecoder().decode(await extractEntry(buffer, infoEntry));
        metadata = parseComicInfo(xml);
      } catch {
        metadata = { title: '', author: '', series: '', language: '' };
      }
    }
    return new CbzBook(buffer, entries, pages, metadata);
  }

  mediaTypeFor(entry) {
    const ext = entry.name.split('.').pop().toLowerCase();
    return IMAGE_TYPES.get(ext) || 'image/jpeg';
  }

  async pageBytes(index) {
    const entry = this.pages[index];
    if (!entry) throw new Error(`No CBZ page at index ${index}.`);
    return {
      bytes: await extractEntry(this.buffer, entry),
      mediaType: this.mediaTypeFor(entry),
      name: entry.name,
    };
  }

  async coverBytes() {
    return this.pageBytes(0);
  }

  async pageUrl(index) {
    const page = await this.pageBytes(index);
    const url = URL.createObjectURL(new Blob([page.bytes], { type: page.mediaType }));
    this.blobUrls.push(url);
    return url;
  }

  revokeBlobs() {
    for (const url of this.blobUrls) URL.revokeObjectURL(url);
    this.blobUrls = [];
  }
}
