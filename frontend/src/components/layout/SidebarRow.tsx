import React from 'react';
import { StarIcon } from '@heroicons/react/24/outline';
import type { MenuItemDef } from '~/constants/menuStructure';
import { menuLinkAttrs } from '~/lib/links/capture';

export interface SidebarItem {
    id: string;
    label: string;
    icon?: MenuItemDef['icon'];
    favouriteKey?: string;
}

interface Props {
    item: SidebarItem;
    nested: boolean;
    active: boolean;
    activeRef?: React.Ref<HTMLButtonElement>;
    favourite: boolean;
    shortcut: boolean;
    onToggle: () => void;
    onNavigate: (id: string) => void;
}

export default function SidebarRow({ item, nested, active, activeRef, favourite, shortcut, onToggle, onNavigate }: Props) {
    const Icon = item.icon;
    const action = favourite ? `Remove ${item.label} from favourites` : `Add ${item.label} to favourites`;
    return (
        <div className={`relative rounded-md text-sm transition-colors ${active
            ? 'bg-primary/10 text-primary font-medium'
            : 'text-gray-400 hover:text-text hover:bg-white/5'}`}>
            <button
                type="button"
                className={`group absolute top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded focus-visible:ring-1 ${nested ? 'left-0' : 'left-2'}`}
                title={action}
                aria-label={action}
                aria-pressed={favourite}
                onClick={onToggle}
            >
                <span className="relative h-5 w-5 transition-opacity duration-150 group-hover:opacity-0 group-focus-visible:opacity-0 motion-reduce:transition-none">
                    {Icon && <Icon className="h-5 w-5" />}
                    {favourite && !shortcut && <span className="absolute -right-0.5 -top-0.5 h-1.5 w-1.5 rounded-full bg-yellow-400" />}
                </span>
                <StarIcon className={`absolute h-5 w-5 text-yellow-400 opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-visible:opacity-100 motion-reduce:transition-none ${favourite ? 'fill-current' : 'fill-none'}`} />
            </button>
            <button
                ref={activeRef}
                onClick={() => onNavigate(item.id)}
                {...menuLinkAttrs(item.id)}
                className={`block w-full truncate rounded-md text-left ${nested ? 'pl-7 pr-2 py-1.5' : 'pl-11 pr-3 py-2'}`}
            >
                {item.label}
            </button>
        </div>
    );
}
