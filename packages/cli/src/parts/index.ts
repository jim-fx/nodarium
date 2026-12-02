import { PART_TEXTS } from './texts';

export type Part = {
  /** what `nodarium parts <id>` and the tool `get_part` take */
  id: string;
  /** what it makes, in one line */
  purpose: string;
  /** the templates it comes from */
  from: string;
  /** what to change to fit it to a plant */
  change: string;
  /** the whole text: the comments, the group or the bindings and a small plant that uses them */
  text: string;
};

/** The comment lines before `nodarium <version>`: `// <id>: <purpose>`, `// from:`, `// change:` */
export function parsePart(id: string, text: string): Part {
  const fields: Record<string, string[]> = {};
  let key: string | undefined;
  for (const line of text.split('\n')) {
    if (!line.startsWith('//')) break;
    const body = line.replace(/^\/\/ ?/, '');
    const field = /^([\w-]+): (.*)$/.exec(body);
    if (field && (field[1] === id || field[1] === 'from' || field[1] === 'change')) {
      key = field[1] === id ? 'purpose' : field[1];
      fields[key] = [field[2]];
    } else if (key) {
      fields[key].push(body);
    }
  }
  const field = (name: string) => {
    if (!fields[name]) {
      throw new Error(`the part ${id} has no "// ${name === 'purpose' ? id : name}:" line`);
    }
    return fields[name].join(' ');
  };
  return { id, purpose: field('purpose'), from: field('from'), change: field('change'), text };
}

/** Every part, by id */
export const PARTS: Part[] = Object.entries(PART_TEXTS).map(([id, text]) => parsePart(id, text));

export function findPart(id: string) {
  const wanted = id.trim().toLowerCase();
  return PARTS.find((part) => part.id === wanted);
}

/** What `nodarium parts` prints: every part as `id: purpose` */
export function partList(parts: Part[] = PARTS) {
  return parts.map((part) => `${part.id}: ${part.purpose}`).join('\n');
}

export const PARTS_ABOUT = 'Parts are small Nodscript texts taken from the templates: a group (or '
  + 'a few bindings) for one pattern of a plant, like the age of an organ, staggered scapes, a '
  + 'rosette or a flower head, and a small plant that uses it. Copy the group into a graph and '
  + 'call it; a group sees nothing of the graph, everything comes in through its parameters.';
