import {HugeiconsIcon} from '@hugeicons/solid-js';
import {Flag02Icon,ShipIcon,PlaneIcon,SubmarineIcon} from '@hugeicons/core-free-icons';
import type {Role} from '../shared/settings.ts';

const roleIcons={theater:Flag02Icon,fleet:ShipIcon,strike:PlaneIcon,submarine:SubmarineIcon};

export function CommanderIcon(props:{role:Role}){
  return <HugeiconsIcon icon={roleIcons[props.role]} class="commander-role-icon" aria-hidden="true"/>;
}
