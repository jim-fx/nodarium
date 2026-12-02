import { type Graph, GROUP_INSTANCE } from '@nodarium/runtime/node';

// The names the commands give the nodes of a text. A name path like `heads<<` is what the id of a
// node is made of, but it says nothing about the node: the readable name of a node in a pipe is
// the binding of the pipe and what the node does, `heads: instance of bract`.

type AnyNode = { id: number; type: string; props?: Record<string, unknown> };

/** The readable names of the nodes of a compiled text, and every name a command takes for them */
export type PartNames = {
  /** the name path of every node, which its id is made of */
  paths: Map<number, string>;
  /** by node id: the binding of a bound node, `heads: instance of bract 2` for one in a pipe */
  names: Map<number, string>;
  /** what each node does, `instance of bract`, for the lines of `run` */
  roles: Map<number, string>;
  /** every name a node can be given by, without whitespace, to the ids it fits */
  aliases: Map<string, Set<number>>;
};

/** A name as the commands compare it: whitespace doesn't count */
export const aliasKey = (name: string) => name.replace(/\s+/g, '');

/** A name path of a binding: no step of a pipe and no input in it */
const isBinding = (local: string) => /^[^.<]+$/.test(local);

function splitGroup(path: string) {
  const slash = path.indexOf('/');
  return slash < 0
    ? { prefix: '', local: path }
    : { prefix: path.slice(0, slash + 1), local: path.slice(slash + 1) };
}

/**
 * The readable names of the nodes of a compiled text by its name paths. A bound node is named by
 * its binding (`stems`, `stems.length` for a node in an input of it). A node in a pipe is the
 * binding and its type, `stems: rotate`, with what it places when it has a `geometry` input,
 * `heads: instance of bract`, the binding of that geometry or its type; two alike in one pipe
 * are numbered from the start of the pipe, `heads: instance of bract 1`. A node in an input of
 * such a node follows it after a comma, `heads: instance of bract 1, scale`. Nodes of a group
 * keep the name of the group in front, `petal/blade`.
 */
export function partNames(graph: Graph, paths: Map<number, string>): PartNames {
  const nodes = new Map<number, AnyNode>();
  const edges: Graph['edges'] = [...graph.edges];
  for (const node of graph.nodes) nodes.set(node.id, node);
  for (const group of graph.groups ?? []) {
    for (const node of group.nodes) nodes.set(node.id, node);
    edges.push(...group.edges);
  }
  const ids = new Map([...paths].map(([id, path]) => [path, id]));
  const typeName = (id: number) => {
    const node = nodes.get(id);
    if (node?.type === GROUP_INSTANCE) {
      return graph.groups?.find((g) => g.id === node.props?.groupId)?.name ?? 'group';
    }
    return node?.type.split('/').pop() ?? 'node';
  };
  /** the binding or the type of what goes into the `geometry` of a node */
  const geometryOf = (id: number) => {
    const edge = edges.find((e) => e[2] === id && e[3] === 'geometry');
    if (!edge) return undefined;
    const path = paths.get(edge[0]);
    if (path !== undefined) {
      const { local } = splitGroup(path);
      if (isBinding(local)) return local;
    }
    return typeName(edge[0]);
  };
  const roles = new Map<number, string>();
  const geometries = new Map<number, string>();
  for (const id of paths.keys()) {
    const geometry = geometryOf(id);
    if (geometry !== undefined) geometries.set(id, geometry);
    roles.set(id, geometry === undefined ? typeName(id) : `${typeName(id)} of ${geometry}`);
  }

  // the steps of one pipe that do the same are numbered from its start, the most `<` first
  const numbers = new Map<string, number>();
  const alike = new Map<string, string[]>();
  for (const [id, path] of paths) {
    if (!path.endsWith('<')) continue;
    const key = `${path.replace(/<+$/, '')}|${roles.get(id)}`;
    alike.set(key, [...(alike.get(key) ?? []), path]);
  }
  for (const steps of alike.values()) {
    if (steps.length < 2) continue;
    steps.sort((a, b) => b.length - a.length);
    for (const [i, step] of steps.entries()) numbers.set(step, i + 1);
  }

  const cache = new Map<string, string>();
  const readable = (local: string, prefix: string): string => {
    const known = cache.get(prefix + local);
    if (known !== undefined) return known;
    const last = local.lastIndexOf('<');
    let name = local;
    if (last >= 0) {
      const step = local.slice(0, last + 1);
      const rest = local.slice(last + 1);
      const id = ids.get(prefix + step);
      const number = numbers.get(prefix + step);
      const role = id === undefined ? step.match(/<+$/)![0] : roles.get(id)!;
      const head = `${readable(step.replace(/<+$/, ''), prefix)}: ${role}${
        number === undefined ? '' : ` ${number}`
      }`;
      name = rest ? `${head}, ${rest.slice(1)}` : head;
    }
    cache.set(prefix + local, name);
    return name;
  };

  const names = new Map<number, string>();
  const aliases = new Map<string, Set<number>>();
  const alias = (name: string, id: number) => {
    const key = aliasKey(name);
    aliases.set(key, (aliases.get(key) ?? new Set()).add(id));
  };
  for (const [id, path] of paths) {
    const { prefix, local } = splitGroup(path);
    const name = prefix + readable(local, prefix);
    names.set(id, name);
    alias(name, id);
    alias(path, id);
    // `heads: bract 2` for `heads: instance of bract 2`
    const geometry = geometries.get(id);
    if (geometry !== undefined && path.endsWith('<')) {
      const number = numbers.get(path);
      const step = local.replace(/<+$/, '');
      alias(
        `${prefix}${readable(step, prefix)}: ${geometry}${number === undefined ? '' : number}`,
        id
      );
    }
  }
  // the nodes the migration of a text of an older version added have no path, they are named by
  // the node and input they go into: `path_info (leaves, scale, a)`
  for (let added = true; added;) {
    added = false;
    for (const id of nodes.keys()) {
      if (names.has(id)) continue;
      const edge = edges.find((e) => e[0] === id && names.has(e[2]));
      if (!edge) continue;
      names.set(id, `${names.get(edge[2])}, ${edge[3]}`);
      added = true;
    }
  }
  return { paths, names, roles, aliases };
}

/**
 * `instance (rosettes)` for a bound node, the name alone for a step of a pipe, which has its type,
 * `random (heads: instance of bract, scale)` for a node in an input of one
 */
export function nameWithType(type: string, name: string) {
  return /: [^,]+$/.test(name) ? name : `${type} (${name})`;
}

/**
 * A message of validateGraph or of a run with the readable names of a text: `gravity (stems)`
 * for `gravity#45111267`, `stems: rotate 2` for `rotate#12345`
 */
export function withPartNames(message: string, names: Map<number, string>) {
  return message.replace(/\b([a-z_0-9]+)#([0-9]+)/g, (whole, type: string, id: string) => {
    const name = names.get(Number(id));
    return name === undefined ? whole : nameWithType(type, name);
  });
}
