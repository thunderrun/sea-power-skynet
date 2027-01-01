import {defaults as balanced} from '../shared/settings.ts';

export const defaults={
  theater:{...balanced.theater,provider:'faux'},
  fleet:{...balanced.fleet,provider:'faux'},
  strike:{...balanced.strike},
  submarine:{...balanced.submarine},
};
