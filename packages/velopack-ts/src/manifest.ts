import { parseSemVer } from './semver.ts';
import type { PackageManifest } from './types.ts';

function decodeXmlEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (full, entity: string) => {
    switch (entity) {
      case 'amp':
        return '&';
      case 'lt':
        return '<';
      case 'gt':
        return '>';
      case 'quot':
        return '"';
      case 'apos':
        return "'";
      default:
        if (entity.startsWith('#x') || entity.startsWith('#X')) {
          const code = Number.parseInt(entity.slice(2), 16);
          return Number.isFinite(code) ? String.fromCodePoint(code) : full;
        }
        if (entity.startsWith('#')) {
          const code = Number.parseInt(entity.slice(1), 10);
          return Number.isFinite(code) ? String.fromCodePoint(code) : full;
        }
        return full;
    }
  });
}

function readTagText(xml: string, tagName: string): string {
  const pattern = new RegExp(`<${tagName}\\b[^>]*>([\\s\\S]*?)</${tagName}>`);
  const match = pattern.exec(xml);
  if (!match) return '';
  const inner = match[1] ?? '';
  const cdata = /^<!\[CDATA\[([\s\S]*?)\]\]>$/.exec(inner.trim());
  if (cdata) return cdata[1] ?? '';
  return decodeXmlEntities(inner);
}

/**
 * Parses a Velopack `.nuspec` or `sq.version` XML document into a `PackageManifest`.
 * Mirrors Velopack's `bundle::read_manifest_from_string`.
 */
export function parseManifestXml(xml: string, requireMainExe = process.platform === 'win32'): PackageManifest {
  const cleaned = xml.replace(/^\uFEFF/, '');
  const id = readTagText(cleaned, 'id').trim();
  if (!id) throw new Error('Missing required manifest property: id');

  const version = readTagText(cleaned, 'version').trim();
  const parsedVersion = parseSemVer(version);
  if (
    !parsedVersion ||
    (parsedVersion.major === 0 &&
      parsedVersion.minor === 0 &&
      parsedVersion.patch === 0 &&
      parsedVersion.prerelease.length === 0)
  ) {
    throw new Error(`Missing or invalid manifest version: "${version}"`);
  }

  const mainExe = readTagText(cleaned, 'mainExe').trim();
  if (requireMainExe && !mainExe) {
    throw new Error('Missing required manifest property: mainExe');
  }

  const title = readTagText(cleaned, 'title').trim() || id;
  const authors = readTagText(cleaned, 'authors').trim();
  const description = readTagText(cleaned, 'description').trim();
  const channel = readTagText(cleaned, 'channel').trim();
  // `shortcutAmuid` is a legacy Velopack typo kept for backwards compatibility.
  const shortcutAumid = readTagText(cleaned, 'shortcutAumid').trim() || readTagText(cleaned, 'shortcutAmuid').trim();
  const releaseNotes = readTagText(cleaned, 'releaseNotes').trim();
  const releaseNotesHtml = readTagText(cleaned, 'releaseNotesHtml').trim();

  return {
    id,
    version: parsedVersion.raw,
    title,
    authors,
    description,
    channel,
    mainExe,
    shortcutAumid,
    releaseNotes,
    releaseNotesHtml,
  };
}
