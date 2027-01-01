import {str} from '@earendil-works/pi-schema';

// Some decoders match the entire string against pattern and ignore separate length limits.
// Use the bridge's complete token alphabet and bounds (ContractValidation.Token).
export const reportedId=(description:string,maxLength=128)=>str({pattern:`^[A-Za-z0-9_.:-]{1,${maxLength}}$`,description});
export const actorId=reportedId('Copy the full unit ID from the current side report.');
export const trackId=reportedId('Track id from the current side plot.');
export const unitArgs={actor_id:actorId};
