/**
 * A `CAB-...` entry inside a bundle is a Unity SerializedFile. These tests build
 * one: the header, a type table with an embedded type tree, and an object table
 * pointing at a `TextAsset`. Getting the table wrong is how a real bundle starts
 * being read as garbage, so the shape is spelled out here rather than mocked.
 */
import { describe, expect, it } from 'vitest';

import { ClassId, SerializedFile } from '../../src/protocol/bootstrap/serialized-file.js';
import { BinaryWriter } from '../binary-writer.js';

const VERSION = 21;
const HASH128 = 16;
const DATA_OFFSET = 512;
const OBJECT_OFFSET = 16;

/** One type-tree node in the compact ("blob") encoding, version 19 and up. */
interface Node {
  version?: number;
  level: number;
  typeFlags?: number;
  type: number;
  name: number;
  byteSize?: number;
  index?: number;
  metaFlag?: number;
}

const encoder = new TextEncoder();

/** A string buffer plus the offsets the nodes point into it. */
function stringBuffer(...values: string[]) {
  const writer = new BinaryWriter();
  const offsets = new Map<string, number>();
  for (const value of values) {
    offsets.set(value, writer.length);
    writer.cstring(value);
  }
  return { bytes: writer.finish(), offsets };
}

function typeTree(nodes: Node[], strings: Uint8Array) {
  const writer = new BinaryWriter().i32(nodes.length).i32(strings.length);
  for (const node of nodes) {
    writer
      .i16(node.version ?? 1)
      .u8(node.level)
      .u8(node.typeFlags ?? 0)
      .u32(node.type)
      .u32(node.name)
      .i32(node.byteSize ?? -1)
      .i32(node.index ?? 0)
      .i32(node.metaFlag ?? 0)
      .i64(0); // ref type hash, present from version 19
  }
  return writer.raw(strings).finish();
}

/** A `TextAsset` type tree: the object name and the payload, both strings. */
function textAssetTree(rootName?: number) {
  const { bytes, offsets } = stringBuffer('TextAsset', 'base', 'string', 'm_Name', 'm_Script');
  const at = (value: string) => offsets.get(value)!;

  return typeTree(
    [
      { level: 0, type: at('TextAsset'), name: rootName ?? at('base') },
      { level: 1, type: at('string'), name: at('m_Name') },
      { level: 1, type: at('string'), name: at('m_Script') },
    ],
    bytes,
  );
}

interface BuildOptions {
  version?: number;
  classId?: number;
  tree?: Uint8Array | null;
  objectCount?: number;
  /** Overrides the payload bytes written after the aligned name. */
  payload?: string;
  typeId?: number;
}

function serializedFile(options: BuildOptions = {}) {
  const {
    version = VERSION,
    classId = ClassId.TextAsset,
    objectCount = 1,
    tree = textAssetTree(),
  } = options;
  const typeClassId = version < 16 && classId === ClassId.MonoBehaviour ? -1 : classId;

  const payload = encoder.encode(options.payload ?? 'return 1');

  // The object's own bytes: an aligned string name, then the payload.
  const body = new BinaryWriter().i32('a'.length).string('a').align().i32(payload.length);
  body.raw(payload).align();
  const objectBytes = body.finish();

  const writer = new BinaryWriter()
    .u32(0) // metadata size
    .u32(0) // total file size
    .u32(version)
    .u32(version >= 22 ? 0 : DATA_OFFSET)
    .u8(1) // big-endian from here on
    .raw(new Uint8Array(3)); // reserved
  if (version >= 22) writer.u32(0).i64(0).i64(DATA_OFFSET).i64(0);
  writer
    .cstring('2022.3.0f1')
    .i32(19) // target platform
    .u8(tree ? 1 : 0)
    .i32(1)
    .i32(typeClassId);
  if (version >= 16) writer.u8(0); // is stripped
  if (version >= 17) writer.i16(-1); // script type index
  if (classId === ClassId.MonoBehaviour) writer.raw(new Uint8Array(HASH128));
  writer.raw(new Uint8Array(HASH128)); // old type hash
  if (tree) {
    writer.raw(tree);
    if (version >= 21) writer.i32(0); // dependency count
  }

  writer.i32(objectCount);
  for (let i = 0; i < objectCount; i++) {
    writer.align().i64(i + 1);
    const offset = OBJECT_OFFSET + i * objectBytes.length;
    if (version >= 22) writer.i64(offset);
    else writer.u32(offset);
    writer.u32(objectBytes.length).i32(options.typeId ?? (version < 16 ? typeClassId : 0));
    if (version < 16) writer.u16(classId);
    if (version < 17) writer.i16(-1);
    if (version === 15 || version === 16) writer.u8(0);
  }

  writer.raw(new Uint8Array(DATA_OFFSET + OBJECT_OFFSET - writer.length));
  for (let i = 0; i < objectCount; i++) writer.raw(objectBytes);
  return writer.finish();
}

describe('a serialized file', () => {
  it('reads the header', () => {
    const file = SerializedFile.open(serializedFile());

    expect(file.fileVersion).toBe(VERSION);
    expect(file.unityVersion).toBe('2022.3.0f1');
    expect(file.targetPlatform).toBe(19);
    expect(file.types).toHaveLength(1);
    expect(file.types[0]?.classId).toBe(ClassId.TextAsset);
  });

  it('finds the type tree children of an object', () => {
    const file = SerializedFile.open(serializedFile());
    const node = file.types[0]!.node;

    expect(node?.children.map((child) => child.name)).toEqual(['m_Name', 'm_Script']);
  });

  it.each([21, 22, 23])('reads a TextAsset relative to the v%i data offset', (version) => {
    const file = SerializedFile.open(serializedFile({ version, payload: 'local x = 1' }));
    const [asset] = file.objectsOfClass(ClassId.TextAsset);

    expect(asset?.byteStart).toBe(DATA_OFFSET + OBJECT_OFFSET);
    const read = file.readTextAsset(asset!);

    expect(read.name).toBe('a');
    expect(new TextDecoder().decode(read.script)).toBe('local x = 1');
  });

  it.each([14, 15, 16, 17, 21, 22])(
    'reads consecutive objects without a v%i type tree',
    (version) => {
      const file = SerializedFile.open(serializedFile({ version, tree: null, objectCount: 2 }));
      const assets = file.objectsOfClass(ClassId.TextAsset);
      expect(assets.map((asset) => asset.pathId)).toEqual([1, 2]);
      expect(file.readTextAsset(assets[1]!)).toEqual({
        name: 'a',
        script: encoder.encode('return 1'),
      });
      expect(() => file.readTypetree(assets[1]!)).toThrow('has no type tree');
    },
  );

  it('walks the type tree into plain values', () => {
    const file = SerializedFile.open(serializedFile({ payload: 'local x = 1' }));
    const [asset] = file.objectsOfClass(ClassId.TextAsset);

    expect(file.readTypetree(asset!)).toEqual({ m_Name: 'a', m_Script: 'local x = 1' });
  });

  it('resolves a name through the common-string table', () => {
    // A high bit turns the offset into an index into Unity's shared table,
    // which holds "AABB" at offset zero.
    const file = SerializedFile.open(serializedFile({ tree: textAssetTree(0x80000000) }));

    expect(file.types[0]!.node?.name).toBe('AABB');
  });

  it('reports a common-string offset the table does not hold', () => {
    const { bytes, offsets } = stringBuffer('TextAsset', 'base', 'string', 'm_Name', 'm_Script');
    const tree = typeTree(
      [
        { level: 0, type: offsets.get('TextAsset')!, name: 0x80000000 | 999_999 },
        { level: 1, type: offsets.get('string')!, name: offsets.get('m_Name')! },
      ],
      bytes,
    );

    expect(() => SerializedFile.open(serializedFile({ tree }))).toThrow('unknown offset 999999');
  });

  it('rejects an empty type tree', () => {
    expect(() =>
      SerializedFile.open(serializedFile({ tree: typeTree([], new Uint8Array()) })),
    ).toThrow('Empty type tree blob');
  });

  it.each([8, 13])('rejects v%i before reading the remaining header', (version) => {
    const header = new BinaryWriter().u32(0).u32(0).u32(version).finish();
    expect(() => SerializedFile.open(header)).toThrow(
      `Unsupported serialized file version ${version} (14+ is required)`,
    );
  });

  it('rejects an object that points at a type it does not have', () => {
    expect(() => SerializedFile.open(serializedFile({ typeId: 7 }))).toThrow(
      'references unknown type 7',
    );
  });

  it.each([14, 15, 16, 21, 22])(
    'recognizes a v%i MonoBehaviour and refuses to read it as a TextAsset',
    (version) => {
      const file = SerializedFile.open(
        serializedFile({
          version,
          classId: ClassId.MonoBehaviour,
          tree: version < 19 ? null : textAssetTree(),
        }),
      );
      const objects = file.objectsOfClass(ClassId.MonoBehaviour);

      expect(objects).toHaveLength(1);
      expect(() => file.readTextAsset(objects[0]!)).toThrow('is not a TextAsset');
    },
  );
});
