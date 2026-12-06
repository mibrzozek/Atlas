import { observer } from 'mobx-react-lite';
import React, { useState } from 'react';

import { FILM, Medium, mediumName } from 'common/lineage';
import { Button, IconSet } from 'widgets';
import { Dialog } from 'widgets/popovers';
import Tabs, { TabItem } from '../../components/Tabs';
import { useStore } from '../../contexts/StoreContext';
import { ClientLocation } from '../../entities/Location';
import { galleryCorner } from '../ContentView/utils';

const TABS: readonly TabItem[] = [
  { label: 'Sources', content: () => <Sources /> },
  { label: 'How it works', content: () => <HowItWorks /> },
  { label: 'Exporting', content: () => <Exporting /> },
];

/**
 * Lineage's settings, opened by the wrench: which Sources are origins and galleries, what it is, and how to
 * export for it. A dialog at the gallery's corner, as Tags and Collections
 */
const LineageSettings = observer(() => {
  const { uiStore } = useStore();
  return (
    <Dialog
      open={uiStore.isLineageSettingsOpen}
      title="Lineage settings"
      icon={IconSet.WRENCH}
      onCancel={uiStore.closeLineageSettings}
      isMovable
      placeAt={galleryCorner}
    >
      {uiStore.isLineageSettingsOpen && (
        <div id="lineage-settings">
          <Tabs label="Lineage settings" items={TABS} />
        </div>
      )}
    </Dialog>
  );
});

export default LineageSettings;

const HowItWorks = () => (
  <div className="lineage-settings-text">
    <p>
      Lineage shows which roll or shoot each of your edited photos came from, and where the photos
      of every roll went.
    </p>

    <h3>Origins and galleries</h3>
    <p>
      An origin is a Source with your unedited files: your film scans, a folder per roll, or the
      shoots off your camera. A gallery is a Source you export your edits into. Choose both under
      Sources.
    </p>

    <h3>How a photo is traced</h3>
    <p>
      Atlas never changes your files. It reads what your editor wrote into each exported photo, and
      looks for the file it was made from, in this order:
    </p>
    <ol>
      <li>
        The original&apos;s document ID, which Lightroom and Photoshop carry into every export.
      </li>
      <li>
        The original&apos;s file name, which Lightroom writes into the export. When two rolls have a
        file of that name, the date the photo was taken decides.
      </li>
      <li>The export&apos;s own name, when it is still the original&apos;s name.</li>
    </ol>
    <p>
      So the trail lives in the exports: a roll knows nothing of its edits. Once the galleries are
      read, Lineage shows it both ways. Click a roll to see every gallery its photos went to, or a
      gallery to see the rolls it came from.
    </p>

    <h3>Keeping it current</h3>
    <p>
      The galleries are read the first time you open Lineage. After you export new photos, choose
      Read again under Sources.
    </p>

    <h3>What it cannot see</h3>
    <ul>
      <li>Exports outside your gallery Sources, such as on your desktop or your phone.</li>
      <li>Exports whose metadata was removed, unless they still carry the original&apos;s name.</li>
    </ul>
  </div>
);

const Exporting = () => (
  <div className="lineage-settings-text">
    <p>
      Lineage needs your editor to keep the metadata in the photos it exports. In most apps that is
      one setting in the export dialog; save it in a preset so every export keeps it.
    </p>

    <h3>Lightroom Classic</h3>
    <p>
      In File, Export, under Metadata, set Include to All Metadata. &quot;Copyright Only&quot; and
      &quot;Copyright &amp; Contact Info Only&quot; remove the trail. Scans converted with Negative
      Lab Pro are exported from Lightroom Classic too, so the same setting applies.
    </p>

    <h3>Lightroom</h3>
    <p>In Export, open the custom settings and set Metadata to All metadata.</p>

    <h3>Photoshop and Camera Raw</h3>
    <p>
      Save the edit with File, Save a Copy as a JPEG or TIFF: it keeps the metadata. Export As and
      Quick Export remove it. In Save for Web (Legacy) and in Camera Raw&apos;s Save Image, set
      Metadata to All.
    </p>

    <h3>Capture One</h3>
    <p>
      Capture One does not carry the original&apos;s ID. In the process recipe&apos;s output naming,
      use Image Name alone, so each export is named exactly like its original.
    </p>

    <h3>darktable</h3>
    <p>
      Keep the export module&apos;s file name as <code>$(FILE_NAME)</code> (as it is at first), so
      each export is named exactly like its original.
    </p>

    <h3>Apple Photos</h3>
    <p>In File, Export, set File Name to Use File Name.</p>

    <h3>Any other app</h3>
    <p>
      Look for a metadata setting in its export dialog and choose All or Keep. Where there is none,
      name each export exactly like its original; only the extension may differ. Names are matched
      only where they are unique across your origins, or the date taken tells them apart.
    </p>
  </div>
);

/** Origins and galleries side by side, as collections and tags are; reading again and own mediums above */
const Sources = observer(() => {
  const { lineageStore, locationStore } = useStore();
  const { originLocations, galleryLocations } = lineageStore;
  const unused = locationStore.locationList.filter(
    (location) => lineageStore.roleOf(location.id) === 'off',
  );

  return (
    <div className="lineage-manager">
      <div className="lineage-manager-toolbar">
        <ReadAgain />
        <AddMedium />
      </div>

      <div className="lineage-manager-columns">
        <section>
          <header>
            <h3>
              Origins <small>{originLocations.length}</small>
            </h3>
          </header>
          <p className="lineage-manager-hint">
            Your unedited files: film scans, a folder per roll, or the shoots off your camera.
          </p>
          <ul>
            {originLocations.map((location) => (
              <li key={location.id} className="lineage-manager-card">
                <SourceName location={location} />
                <MediumChoices
                  label={`What ${location.name} was made on`}
                  value={lineageStore.mediums.get(location.id)}
                  onChange={(medium) => lineageStore.setMedium(location.id, medium)}
                />
                <RemoveButton
                  tooltip="No longer an origin"
                  onClick={() => lineageStore.setLocationRole(location.id, 'off')}
                />
              </li>
            ))}
          </ul>
          <AddOrigin sources={unused} />
        </section>

        <section>
          <header>
            <h3>
              Galleries <small>{galleryLocations.length}</small>
            </h3>
          </header>
          <p className="lineage-manager-hint">Where you export your edits into.</p>
          <ul>
            {galleryLocations.map((location) => (
              <li key={location.id} className="lineage-manager-card">
                <SourceName location={location} />
                <RemoveButton
                  tooltip="No longer a gallery"
                  onClick={() => lineageStore.setLocationRole(location.id, 'off')}
                />
              </li>
            ))}
          </ul>
          <AddGallery sources={unused} />
        </section>
      </div>
    </div>
  );
});

const SourceName = ({ location }: { location: ClientLocation }) => (
  <span className="lineage-manager-name" title={location.path}>
    {location.name}
  </span>
);

const RemoveButton = ({ tooltip, onClick }: { tooltip: string; onClick: () => void }) => (
  <button
    type="button"
    className="btn-icon lineage-manager-remove"
    aria-label={tooltip}
    data-tooltip={tooltip}
    onClick={onClick}
  >
    {IconSet.CLOSE}
  </button>
);

/** Film, digital or one of the user's own, as the segmented choices of the Lineage bar */
const MediumChoices = observer(
  ({
    label,
    value,
    onChange,
  }: {
    label: string;
    value: Medium | undefined;
    onChange: (medium: Medium) => void;
  }) => {
    const { lineageStore } = useStore();
    return (
      <div className="lineage-choices" role="radiogroup" aria-label={label}>
        {lineageStore.mediumChoices.map((medium) => (
          <button
            key={medium}
            type="button"
            role="radio"
            aria-checked={value === medium}
            onClick={() => onChange(medium)}
          >
            {mediumName(medium)}
          </button>
        ))}
      </div>
    );
  },
);

/** At the foot of the origins: a Source not used yet, what it was made on, and Add */
const AddOrigin = observer(({ sources }: { sources: ClientLocation[] }) => {
  const { lineageStore } = useStore();
  const [locationId, setLocationId] = useState('');
  const [medium, setMedium] = useState<Medium>(FILM);
  const chosen = sources.find((source) => source.id === locationId);

  return (
    <footer>
      <SourceSelect sources={sources} value={chosen?.id ?? ''} onChange={setLocationId} />
      <MediumChoices label="What the new origin was made on" value={medium} onChange={setMedium} />
      <Button
        styling="outlined"
        icon={IconSet.PLUS}
        text="Add"
        disabled={chosen === undefined}
        onClick={() => {
          if (chosen !== undefined) {
            lineageStore.addOrigin(chosen.id, medium);
            setLocationId('');
          }
        }}
      />
    </footer>
  );
});

const AddGallery = observer(({ sources }: { sources: ClientLocation[] }) => {
  const { lineageStore } = useStore();
  const [locationId, setLocationId] = useState('');
  const chosen = sources.find((source) => source.id === locationId);

  return (
    <footer>
      <SourceSelect sources={sources} value={chosen?.id ?? ''} onChange={setLocationId} />
      <Button
        styling="outlined"
        icon={IconSet.PLUS}
        text="Add"
        disabled={chosen === undefined}
        onClick={() => {
          if (chosen !== undefined) {
            lineageStore.setLocationRole(chosen.id, 'gallery');
            setLocationId('');
          }
        }}
      />
    </footer>
  );
});

const SourceSelect = ({
  sources,
  value,
  onChange,
}: {
  sources: ClientLocation[];
  value: string;
  onChange: (locationId: string) => void;
}) => (
  <select
    aria-label="Source"
    value={value}
    disabled={sources.length === 0}
    onChange={(e) => onChange(e.target.value)}
  >
    <option value="" disabled>
      {sources.length === 0 ? 'Every Source is in use' : 'Add a Source…'}
    </option>
    {sources.map((source) => (
      <option key={source.id} value={source.id}>
        {source.name}
      </option>
    ))}
  </select>
);

const ReadAgain = observer(() => {
  const { lineageStore } = useStore();
  const { isScanning, scanProgress } = lineageStore;
  return (
    <Button
      styling="outlined"
      icon={IconSet.RELOAD}
      text={
        isScanning && scanProgress !== undefined && scanProgress.total > 0
          ? `Reading ${scanProgress.done} of ${scanProgress.total}`
          : isScanning
          ? 'Reading…'
          : 'Read again'
      }
      tooltip="Read the galleries again, after you export new photos"
      disabled={isScanning}
      onClick={() => void lineageStore.scan(true)}
    />
  );
});

/** A medium of the user's own, besides film and digital, such as half frame or instant */
const AddMedium = observer(() => {
  const { lineageStore } = useStore();
  const [name, setName] = useState('');
  const add = () => {
    lineageStore.addMedium(name);
    setName('');
  };

  return (
    <div className="lineage-manager-medium">
      <input
        className="input"
        type="text"
        value={name}
        placeholder="New medium, such as half frame"
        aria-label="New medium"
        spellCheck={false}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            add();
          }
        }}
      />
      <Button text="Add medium" disabled={name.trim() === ''} onClick={add} />
    </div>
  );
});
