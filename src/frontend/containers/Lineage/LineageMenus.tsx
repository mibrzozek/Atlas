import { observer } from 'mobx-react-lite';
import React from 'react';

import { isOriginShown, mediumName } from 'common/lineage';
import { IconSet } from 'widgets';
import {
  MenuButton,
  MenuCheckboxItem,
  MenuDivider,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSubItem,
  MenuTextItem,
} from 'widgets/menus';
import { useStore } from '../../contexts/StoreContext';
import { ClientLocation } from '../../entities/Location';
import { LocationLineageRole } from '../../stores/LineageStore';

const ROLES: readonly (readonly [LocationLineageRole, string])[] = [
  ['origin', 'Origin'],
  ['gallery', 'Gallery'],
  ['off', 'Not used'],
];

/** Which origins the graph shows: all, none, one medium, or any rolls and shoots picked one by one */
export const OriginPicker = observer(() => {
  const { lineageStore } = useStore();
  const { shownOrigins, mediumChoices } = lineageStore;
  const origins = lineageStore.graph.sources;
  const shown = origins.filter((origin) => isOriginShown(shownOrigins, origin.id));
  const mediums = mediumChoices.filter((medium) =>
    origins.some((origin) => lineageStore.mediumOf(origin) === medium),
  );

  const label =
    shown.length === origins.length
      ? 'All origins'
      : shown.length === 0
      ? 'No origins'
      : shown.length === 1
      ? shown[0].name
      : `${shown.length} origins`;

  return (
    <MenuButton
      id="lineage-origins"
      text={label}
      icon={IconSet.ARROW_DOWN}
      tooltip="Which rolls and shoots to trace into the galleries"
      menuID="lineage-origins-menu"
      isCollapsible={false}
      staysOpen
    >
      <MenuCheckboxItem
        text="All origins"
        checked={shown.length === origins.length && origins.length > 0}
        onClick={() =>
          lineageStore.showOrigins(shown.length === origins.length ? new Set() : 'all')
        }
      />
      {mediums.length > 1 ? (
        <>
          {mediums.map((medium) => (
            <MenuItem
              key={medium}
              text={`Only ${mediumName(medium).toLowerCase()}`}
              onClick={() =>
                lineageStore.showOrigins(
                  new Set(
                    origins
                      .filter((origin) => lineageStore.mediumOf(origin) === medium)
                      .map((origin) => origin.id),
                  ),
                )
              }
            />
          ))}
        </>
      ) : (
        <></>
      )}
      {origins.length > 0 ? <MenuDivider /> : <></>}
      {origins.map((origin) => (
        <MenuCheckboxItem
          key={origin.id}
          text={origin.name}
          checked={isOriginShown(shownOrigins, origin.id)}
          onClick={() => lineageStore.toggleShownOrigin(origin.id)}
        />
      ))}
    </MenuButton>
  );
});

/** The wrench: read the galleries again, and say what each Source is */
export const LineageSettings = observer(() => {
  const { lineageStore, locationStore } = useStore();
  const { isScanning, scanProgress } = lineageStore;

  return (
    <MenuButton
      id="lineage-settings"
      text="Lineage settings"
      icon={IconSet.WRENCH}
      tooltip="Read the galleries again, and choose what each Source is"
      menuID="lineage-settings-menu"
    >
      <MenuItem
        text={
          isScanning && scanProgress !== undefined && scanProgress.total > 0
            ? `Reading ${scanProgress.done} of ${scanProgress.total}`
            : isScanning
            ? 'Reading…'
            : 'Read again'
        }
        icon={IconSet.RELOAD}
        disabled={isScanning}
        onClick={() => void lineageStore.scan(true)}
      />
      <MenuDivider />
      {locationStore.locationList.map((location) => (
        <SourceSettings key={location.id} location={location} />
      ))}
    </MenuButton>
  );
});

/** One Source: an origin, a gallery or not used; an origin also says what it was made on */
const SourceSettings = observer(({ location }: { location: ClientLocation }) => {
  const { lineageStore } = useStore();
  const role = lineageStore.roleOf(location.id);
  const chosen = lineageStore.mediums.get(location.id);

  return (
    <MenuSubItem text={location.name} icon={IconSet.FOLDER_CLOSE}>
      <MenuRadioGroup label="Role">
        {ROLES.map(([choice, name]) => (
          <MenuRadioItem
            key={choice}
            text={name}
            checked={role === choice}
            onClick={() => lineageStore.setLocationRole(location.id, choice)}
          />
        ))}
      </MenuRadioGroup>
      {role === 'origin' && (
        <>
          <MenuDivider />
          <MenuRadioGroup label="Medium">
            {[
              <MenuRadioItem
                key="from folders"
                text="Medium from folder names"
                checked={chosen === undefined}
                onClick={() => lineageStore.setMedium(location.id, undefined)}
              />,
              ...lineageStore.mediumChoices.map((medium) => (
                <MenuRadioItem
                  key={medium}
                  text={mediumName(medium)}
                  checked={chosen === medium}
                  onClick={() => lineageStore.setMedium(location.id, medium)}
                />
              )),
            ]}
          </MenuRadioGroup>
          <MenuTextItem
            placeholder="New medium, then Enter"
            icon={IconSet.PLUS}
            onSubmit={(name) => lineageStore.addMedium(location.id, name)}
          />
        </>
      )}
    </MenuSubItem>
  );
});
