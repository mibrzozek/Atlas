import {
  buildLineageGraph,
  inferOriginKind,
  isOriginShown,
  lineageNodeAt,
  mediumName,
  newMedium,
  toggleOrigin,
  LineageFileRef,
  parseXmpLineage,
  XmpLineageMeta,
} from '../common/lineage';

const makeFile = (
  id: string,
  locationId: string,
  relativePath: string,
  dateCreated?: number,
): LineageFileRef => {
  const name = relativePath.split('/').pop() ?? relativePath;
  const extension = name.includes('.') ? name.split('.').pop()! : '';
  return {
    id,
    locationId,
    name,
    relativePath,
    absolutePath: `/${locationId}/${relativePath}`,
    extension,
    dateCreated,
  };
};

describe('lineage XMP parsing and graph matching', () => {
  it('extracts Lightroom crs:RawFileName and xmpMM document IDs from XMP chunks', () => {
    const sample = `binary-prefix<x:xmpmeta xmlns:x="adobe:ns:meta/">
      <rdf:RDF><rdf:Description
        xmpMM:DocumentID="xmp.did:aaa"
        xmpMM:OriginalDocumentID="1CAE9CF86D1CB884"
        stRef:documentID="1CAE9CF86D1CB884"
        crs:RawFileName="000011930032.tif"
        xmp:CreateDate="2026-10-15T18:22:00"
      /></rdf:RDF></x:xmpmeta>trailing`;
    expect(parseXmpLineage(sample)).toEqual({
      rawFileName: '000011930032.tif',
      originalDocumentID: '1CAE9CF86D1CB884',
      derivedDocumentID: '1CAE9CF86D1CB884',
      dateTimeOriginal: '2026-10-15T18:22:00',
    });
    expect(parseXmpLineage('no xmp here')).toEqual({});
  });

  it('decodes XML entities and parses element-form XMP lineage tags', () => {
    const sample = `<x:xmpmeta xmlns:x="adobe:ns:meta/">
      <rdf:RDF><rdf:Description
        crs:RawFileName="Ben &amp; Jerry&apos;s &quot;Roll&quot; &lt;1&gt;.tif"
      >
        <stRef:documentID>xmp.did:elem-doc-123</stRef:documentID>
        <exif:DateTimeOriginal>2026:10:15 18:22:00</exif:DateTimeOriginal>
      </rdf:Description></rdf:RDF></x:xmpmeta>`;
    expect(parseXmpLineage(sample)).toEqual({
      rawFileName: 'Ben & Jerry\'s "Roll" <1>.tif',
      derivedDocumentID: 'xmp.did:elem-doc-123',
      dateTimeOriginal: '2026:10:15 18:22:00',
    });
  });

  it('disambiguates duplicate digital filenames using colon-formatted EXIF dates', () => {
    const locations = new Map([
      ['shoots', { name: '002 SHOOTS', path: 'C:\\002 SHOOTS' }],
      ['galleries', { name: '005 GALLERIES', path: 'C:\\005 GALLERIES' }],
    ]);

    const t2024 = Date.parse('2024-05-01T12:00:00');
    const t2026 = Date.parse('2026-10-15T18:22:00');

    const origins: LineageFileRef[] = [
      makeFile('s1', 'shoots', '2024 Spring/IMG_0001.CR2', t2024),
      makeFile('s2', 'shoots', '2026 SF Night/IMG_0001.CR2', t2026),
    ];
    const galleries: LineageFileRef[] = [
      makeFile('g1', 'galleries', '134 LONG SF NIGHTS/sf-night-01.jpg'),
    ];
    const xmp = new Map<string, XmpLineageMeta>([
      ['g1', { rawFileName: 'IMG_0001.CR2', dateTimeOriginal: '2026:10:15 18:22:00' }],
    ]);

    const graph = buildLineageGraph(origins, galleries, xmp, locations);
    expect(graph.byGalleryFileId.get('g1')?.sourceFile.id).toBe('s2');
    expect(graph.byGalleryFileId.get('g1')?.sourceFolderId).toBe('shoots::2026 SF Night');
  });

  it('distinguishes film rolls from digital RAW shoots', () => {
    expect(inferOriginKind('001 FILM SCANS', 'R189', new Set(['tif']))).toBe('film');
    expect(inferOriginKind('002 SHOOTS', 'SF Night', new Set(['cr2']))).toBe('digital');
    expect(inferOriginKind('Misc', '2026-10 Portrait', new Set(['arw']))).toBe('digital');
    expect(inferOriginKind('001 FILM SCANS', 'Custom Roll', new Set(['jpg']))).toBe('film');
  });

  it('matches renamed gallery exports via crs:RawFileName and disambiguates duplicate digital filenames by date', () => {
    const locations = new Map([
      ['film', { name: '001 FILM SCANS', path: 'F:\\001 FILM SCANS' }],
      ['shoots', { name: '002 SHOOTS', path: 'C:\\002 SHOOTS' }],
      ['galleries', { name: '005 GALLERIES', path: 'C:\\005 GALLERIES' }],
    ]);

    const t2024 = Date.parse('2024-05-01T12:00:00Z');
    const t2026 = Date.parse('2026-10-15T18:00:00Z');

    const origins: LineageFileRef[] = [
      makeFile('s1', 'film', 'R189/000011930032.tif'),
      makeFile('s2', 'film', 'R189/000011930033.tif'),
      makeFile('s3', 'shoots', '2024 Spring/IMG_0001.CR2', t2024),
      makeFile('s4', 'shoots', '2026 SF Night/IMG_0001.CR2', t2026),
    ];

    const galleries: LineageFileRef[] = [
      // Renamed film export matched via crs:RawFileName
      makeFile('g1', 'galleries', '135 TURKEY WHALE/SSUM-1.jpg'),
      // Same roll exported to a second gallery
      makeFile('g2', 'galleries', '136 NOIR BEACH/NOIR-33.jpg'),
      // Digital RAW export disambiguated to 2026 SF Night (not 2024 Spring) by capture date
      makeFile('g3', 'galleries', '134 LONG SF NIGHTS/sf-night-01.jpg', t2026),
    ];

    const xmp = new Map<string, XmpLineageMeta>([
      ['g1', { rawFileName: '000011930032.tif' }],
      ['g2', { rawFileName: '000011930033.tif' }],
      ['g3', { rawFileName: 'IMG_0001.CR2', dateTimeOriginal: '2026-10-15T18:00:00Z' }],
    ]);

    const graph = buildLineageGraph(origins, galleries, xmp, locations);

    expect(graph.edges).toHaveLength(3);
    expect(graph.byGalleryFileId.get('g1')?.sourceFile.id).toBe('s1');
    expect(graph.byGalleryFileId.get('g2')?.sourceFile.id).toBe('s2');
    expect(graph.byGalleryFileId.get('g3')?.sourceFile.id).toBe('s4');
    expect(graph.byGalleryFileId.get('g3')?.sourceFolderId).toBe('shoots::2026 SF Night');

    const r189 = graph.sources.find((s) => s.name === 'R189')!;
    expect(r189.kind).toBe('film');
    expect(r189.linkedFiles).toBe(2);
    expect(r189.totalFiles).toBe(2);

    const sfShoot = graph.sources.find((s) => s.name === '2026 SF Night')!;
    expect(sfShoot.kind).toBe('digital');
    expect(sfShoot.linkedFiles).toBe(1);
  });
});

describe('finding a folder of the Sources panel in the graph', () => {
  const node = (id: string, folderPath: string) =>
    ({ id, folderPath } as unknown as import('../common/lineage').LineageFolderNode);
  const graph = {
    sources: [node('scans::R101', 'D:\\Scans\\R101'), node('loose::Loose', 'D:\\Loose')],
    galleries: [node('gal::Coast', 'D:\\Galleries\\Coast')],
  };

  it('finds a roll and a gallery by their folder, in any case and either slash', () => {
    expect(lineageNodeAt(graph, 'd:/scans/r101/')).toEqual({ type: 'source', id: 'scans::R101' });
    expect(lineageNodeAt(graph, 'D:\\Galleries\\Coast')).toEqual({
      type: 'gallery',
      id: 'gal::Coast',
    });
  });

  it('finds the folder a deeper one lies inside, and not one whose name only starts the same', () => {
    expect(lineageNodeAt(graph, 'D:\\Scans\\R101\\extra')).toEqual({
      type: 'source',
      id: 'scans::R101',
    });
    expect(lineageNodeAt(graph, 'D:\\Scans\\R1010')).toBeUndefined();
    expect(lineageNodeAt(graph, 'D:\\Galleries')).toBeUndefined();
  });
});

describe('choosing origins and mediums', () => {
  const all = ['a', 'b', 'c'];

  it('turns one origin off from all, and is all again once every one is back on', () => {
    const withoutB = toggleOrigin('all', 'b', all);
    expect(isOriginShown(withoutB, 'a')).toBe(true);
    expect(isOriginShown(withoutB, 'b')).toBe(false);
    expect(toggleOrigin(withoutB, 'b', all)).toBe('all');
  });

  it('builds up a choice from none', () => {
    const onlyC = toggleOrigin(new Set(), 'c', all);
    expect([...(onlyC as Set<string>)]).toEqual(['c']);
    expect(isOriginShown(onlyC, 'a')).toBe(false);
  });

  it('names mediums, and refuses an empty or a taken one in any case', () => {
    expect(mediumName('film')).toBe('Film');
    expect(mediumName('Instant')).toBe('Instant');
    expect(newMedium('  Instant ', [])).toBe('Instant');
    expect(newMedium('FILM', [])).toBeUndefined();
    expect(newMedium('instant', ['Instant'])).toBeUndefined();
    expect(newMedium('   ', [])).toBeUndefined();
  });
});
