/*
 * What the status light part keeps between draws, which its hooks and views read.
 */
import { freshListenUi } from './status-light-listen.ts';
import type { ListenUi } from './status-light-listen.ts';
import type { StatusLightHealth } from './status-light.ts';

export interface LightState {
  health: StatusLightHealth | null;
  healthOpen: boolean;
  // what the light shows, from the last answer
  level: string | undefined;
  tooltip: string;
  checks: StatusLightHealth['checks'] | null;
  // the hint and who markup as last drawn (null: never): the same markup is not drawn again, so a note stays put
  hintMarkup: string | null;
  hintHidden: boolean;
  whoMarkup: string | null;
  whoHidden: boolean;
  repoUi: ListenUi;
  storyUi: ListenUi;
  detailsOpen: boolean;
}

export const freshLightState = (): LightState => ({
  health: null,
  healthOpen: false,
  level: undefined,
  tooltip: 'Checking the connection…',
  checks: null,
  hintMarkup: null,
  hintHidden: true,
  whoMarkup: null,
  whoHidden: true,
  repoUi: freshListenUi(),
  storyUi: freshListenUi(),
  detailsOpen: false,
});
