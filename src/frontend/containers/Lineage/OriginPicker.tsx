import { observer } from 'mobx-react-lite';
import React from 'react';

import { isOriginShown, mediumName } from 'common/lineage';
import { IconSet } from 'widgets';
import { MenuButton, MenuCheckboxItem, MenuDivider, MenuItem } from 'widgets/menus';
import { useStore } from '../../contexts/StoreContext';

/** Beside the title: which origin Sources the graph traces, all, none or any of them */
const OriginPicker = observer(() => {
  const { lineageStore, uiStore } = useStore();
  const { shownOrigins, originLocations } = lineageStore;
  const shown = originLocations.filter((origin) => isOriginShown(shownOrigins, origin.id));
  const isAllShown = originLocations.length > 0 && shown.length === originLocations.length;

  const label =
    originLocations.length === 0
      ? 'No origins yet'
      : isAllShown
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
      tooltip="Which origins to trace into the galleries"
      menuID="lineage-origins-menu"
      isCollapsible={false}
      staysOpen
    >
      {originLocations.length === 0 ? (
        <MenuItem text="Add origins…" onClick={uiStore.openLineageSettings} />
      ) : (
        <>
          <MenuCheckboxItem
            text="All origins"
            checked={isAllShown}
            onClick={() => lineageStore.showOrigins(isAllShown ? new Set() : 'all')}
          />
          <MenuDivider />
          {originLocations.map((origin) => {
            const medium = lineageStore.mediums.get(origin.id);
            return (
              <MenuCheckboxItem
                key={origin.id}
                text={origin.name}
                accelerator={medium !== undefined ? <span>{mediumName(medium)}</span> : undefined}
                checked={isOriginShown(shownOrigins, origin.id)}
                onClick={() => lineageStore.toggleShownOrigin(origin.id)}
              />
            );
          })}
        </>
      )}
    </MenuButton>
  );
});

export default OriginPicker;
