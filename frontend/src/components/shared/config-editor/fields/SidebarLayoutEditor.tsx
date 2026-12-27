import { useEffect, useState, type ReactNode } from 'react';
import {
    DndContext, pointerWithin, rectIntersection, KeyboardSensor, PointerSensor, useSensor, useSensors,
    useDraggable, useDroppable, DragOverlay, type DragEndEvent, type CollisionDetection,
} from '@dnd-kit/core';
import { arrayMove, sortableKeyboardCoordinates } from '@dnd-kit/sortable';
import {
    Bars3Icon, ChevronDownIcon, ChevronRightIcon, ChevronUpIcon, PencilIcon, TrashIcon, PlusIcon,
} from '@heroicons/react/24/outline';
import { FIXED_SECTION_IDS, getDefaultLayout, reconcileLayout, type SidebarLayoutSection } from '~/constants/menuStructure';
import {
    renameItemInLayout, addGroupToLayout, deleteSectionFromLayout, renameSectionInLayout,
    isDefaultLayout, getAvailableGroups, moveSidebarItem, visibleLayout,
} from '~/constants/sidebarLayoutUtils';
import { usePluginPages } from '~/plugins/pages';
import BooleanField from './BooleanField';
import './sidebar-editor.css';

type Layout = SidebarLayoutSection[];
type Sidebar = { layout?: Layout; excludedItems?: string[] } | undefined;
type Position = { index: number; count: number; move: (delta: number) => void };
const collision: CollisionDetection = args => args.pointerCoordinates ? pointerWithin(args) : rectIntersection(args);
const focusHandle = (key: string) => requestAnimationFrame(() => document.getElementById('arrange-' + key)?.focus());

function ArrangeRow({ id, name, children, position }: { id: string; name: string; children: ReactNode; position?: Position }) {
    const { setNodeRef, setActivatorNodeRef, attributes, listeners, isDragging } = useDraggable({ id, data: { name } });
    const drop = useDroppable({ id, disabled: !position });
    const group = id.startsWith('group:');
    return <div ref={setNodeRef} data-dragging={isDragging || undefined} className="arrange-wrapper">
        <div ref={drop.setNodeRef} className={group ? 'arrange-row group-head' : 'arrange-row'} data-target={drop.isOver || undefined}>
            <button ref={setActivatorNodeRef} className="arrange-handle" id={'arrange-' + id}
                {...attributes} {...listeners} aria-label={'Move ' + name} title="Drag or use Alt and ↑ ↓"
                onKeyDown={e => {
                    if (position && e.altKey && ['ArrowUp', 'ArrowDown'].includes(e.key)) {
                        e.preventDefault();
                        e.stopPropagation();
                        position.move(e.key === 'ArrowUp' ? -1 : 1);
                    } else listeners?.onKeyDown?.(e);
                }}><Bars3Icon/></button>
            {children}
            {position && <div className="arrange-arrows">
                <button aria-label={'Move ' + name + ' up'} disabled={position.index === 0} onClick={() => position.move(-1)}><ChevronUpIcon/></button>
                <button aria-label={'Move ' + name + ' down'} disabled={position.index === position.count - 1} onClick={() => position.move(1)}><ChevronDownIcon/></button>
            </div>}
        </div>
    </div>;
}

function Name({ name, onChange, original, disabled }: {
    name: string; onChange: (value: string) => void; original?: string; disabled?: boolean;
}) {
    const [editing, edit] = useState(false);
    const [text, set] = useState(name);
    if (!editing) return <div className="arrange-name">
        <span>{name}{original && original !== name && <small>{original}</small>}</span>
        {!disabled && <button aria-label={'Rename ' + name} onClick={() => { set(name); edit(true); }}><PencilIcon/></button>}
    </div>;
    function save() {
        const next = text.trim() || original;
        if (next && next !== name) onChange(next);
        edit(false);
    }
    return <input data-escape-scope autoFocus value={text} onFocus={e => e.target.select()} aria-label={'Name for ' + name}
        className="workspace-filter arrange-name" onChange={e => set(e.target.value)} onBlur={save}
        onKeyDown={e => {
            if (e.key !== 'Escape' && e.key !== 'Enter') return;
            e.stopPropagation();
            e.preventDefault();
            if (e.key === 'Escape') edit(false);
            else save();
        }}/>;
}

function RestorePane({ children }: { children: ReactNode }) {
    const { setNodeRef, isOver } = useDroppable({ id: 'hidden' });
    return <aside ref={setNodeRef} className="arrange-hidden" data-target={isOver || undefined}>{children}</aside>;
}

export default function SidebarLayoutEditor({ value, onChange }: { value: Sidebar; onChange: (value: Sidebar) => void }) {
    const { menu, available } = usePluginPages();
    const [before] = useState(value);
    const [query, search] = useState('');
    const [collapsed, collapse] = useState<string[]>([]);
    const [dragging, drag] = useState('');
    useEffect(() => {
        if (!dragging) return;
        // Let dnd-kit cancel the gesture without dismissing the native dialog.
        const escape = (e: KeyboardEvent) => { if (e.key === 'Escape') e.preventDefault(); };
        window.addEventListener('keydown', escape, true);
        return () => window.removeEventListener('keydown', escape, true);
    }, [dragging]);
    const [notice, announce] = useState('');
    const [remove, confirmRemove] = useState('');
    const [newTitle, setNewTitle] = useState('');
    const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
        useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
    const excluded = value?.excludedItems ?? [];
    const layout = value?.layout ? reconcileLayout(value.layout, excluded, menu).sections : getDefaultLayout(menu);
    const visible = visibleLayout(layout, excluded);
    const hidden = getAvailableGroups(visible, menu);
    const parent = (id: string) => layout.find(section => section.items.includes(id));
    const label = (id: string) => parent(id)?.itemLabels?.[id] || menu[id].label;
    const matched = hidden.map(group => ({ ...group, items: group.items.filter(item =>
        [group.title, parent(item.id)?.title, label(item.id), item.label, item.id].join(' ').toLowerCase().includes(query.trim().toLowerCase())
    ) })).filter(group => group.items.length);
    const dirty = JSON.stringify(value) !== JSON.stringify(before);

    function save(next: Layout, message: string, exclusions = excluded) {
        const items = [...new Set(exclusions)];
        onChange(isDefaultLayout(next, items, menu) ? undefined : { layout: next, excludedItems: items.length ? items : undefined });
        announce(message);
        confirmRemove('');
    }

    function show(ids: string[], name: string, enabled: boolean) {
        const missing = ids.filter(id => !parent(id));
        const next = missing.length ? addGroupToLayout(layout, menu[missing[0]].defaultSection, missing) : layout;
        save(next, name + (enabled ? ' restored' : ' hidden'),
            enabled ? excluded.filter(id => !ids.includes(id)) : [...excluded, ...ids]);
    }

    function moveGroup(index: number, to: number) {
        if (!layout[to] || index === to) return;
        save(arrayMove(layout, index, to), `${layout[index].title} moved to group ${to + 1} of ${layout.length}`);
        focusHandle('group:' + layout[index].id);
    }

    function move(id: string, target: string, to?: number, restore = false) {
        const section = layout.find(s => s.id === target);
        if (!section || FIXED_SECTION_IDS.has(target) || (to !== undefined && (to < 0 || to >= section.items.length))) return;
        const next = moveSidebarItem(layout, id, target, to);
        const dest = next.find(s => s.id === target)!;
        collapse(current => current.filter(group => group !== target));
        save(next, `${label(id)} moved to ${dest.title}, position ${dest.items.indexOf(id) + 1} of ${dest.items.length}`,
            restore ? excluded.filter(item => item !== id) : excluded);
        focusHandle('page:' + id);
    }

    function drop({ active, over }: DragEndEvent) {
        drag('');
        if (!over || over.id === active.id) return;
        const source = String(active.id), target = String(over.id);
        const id = source.substring(source.indexOf(':') + 1);
        const page = target.startsWith('page:') ? target.slice(5) : '';
        const section = page ? parent(page) : layout.find(s => 'group:' + s.id === target);
        if (source.startsWith('group:')) {
            if (section) moveGroup(layout.findIndex(s => s.id === id), layout.indexOf(section));
        } else if (target === 'hidden') show([id], label(id), false);
        else if (section) move(id, section.id, page ? section.items.indexOf(page) : undefined, source.startsWith('hidden:'));
    }

    return <section data-dragging={dragging ? true : undefined} className="preference-section arrange" data-setting="ui.sidebar.layout">
        <div className="preference-section-head">
            <div className="inspection-line">
                <h3>Edit sidebar {value && <small className="preference-modified">Modified</small>}</h3>
                <button className="workspace-control" disabled={!dirty} title="Undo changes since opening this section"
                    onClick={() => { onChange(before); announce('Reverted this visit’s changes'); }}>Discard changes</button>
                <button className="workspace-control" disabled={!value} onClick={() => {
                    onChange(undefined); announce('Restored default sidebar'); collapse([]);
                }}>Restore defaults</button>
            </div>
            <p>Drag a handle or press Alt + ↑ / ↓ on it. Use a page’s group menu to move it to another section.</p>
        </div>
        <DndContext sensors={sensors} collisionDetection={collision} onDragStart={e => drag(e.active.data.current?.name ?? '')}
            onDragEnd={drop} onDragCancel={() => drag('')}>
            <div className="arrange-panes">
                <div className="arrange-layout">
                    <div className="inspection-line">
                        <form className="inspection-line" onSubmit={e => {
                            e.preventDefault();
                            if (!newTitle.trim()) return;
                            const id = 'custom-' + crypto.randomUUID();
                            save([{ id, title: newTitle.trim(), isCustom: true, items: [] }, ...layout], 'Added ' + newTitle.trim());
                            setNewTitle('');
                            focusHandle('group:' + id);
                        }}>
                            <input className="workspace-filter" aria-label="New group name" value={newTitle} placeholder="New group name"
                                onChange={e => setNewTitle(e.target.value)}/>
                            <button className="workspace-control" disabled={!newTitle.trim()}><PlusIcon/>Add group</button>
                        </form>
                        <button className="inspection-link" onClick={() => collapse(collapsed.length ? [] : layout.map(s => s.id))}>
                            {collapsed.length ? 'Expand all' : 'Collapse all'}
                        </button>
                    </div>
                    {layout.map((section, index) => {
                        const { id, items, title } = section;
                        const fixed = FIXED_SECTION_IDS.has(id);
                        const closed = collapsed.includes(id);
                        const count = visible[index].items.length;
                        return <div key={id} className="arrange-group">
                            <ArrangeRow id={'group:' + id} name={title}
                                position={{ index, count: layout.length, move: delta => moveGroup(index, index + delta) }}>
                                <button aria-label={(closed ? 'Expand ' : 'Collapse ') + title} aria-expanded={!closed}
                                    onClick={() => collapse(closed ? collapsed.filter(key => key !== id) : [...collapsed, id])}>
                                    {closed ? <ChevronRightIcon/> : <ChevronDownIcon/>}
                                </button>
                                <Name name={title} disabled={fixed} onChange={next =>
                                    save(renameSectionInLayout(layout, index, next), 'Renamed group to ' + next)}/>
                                {fixed ? <small>Required</small> : <>
                                    <small>{count} / {items.length}</small>
                                    <button aria-label={'Remove ' + title} onClick={() => confirmRemove(id)}><TrashIcon/></button>
                                    {!!items.length && <BooleanField label={'Show ' + title} value={count > 0}
                                        onChange={enabled => show(items, title, enabled)}/>}
                                </>}
                            </ArrangeRow>
                            {remove === id && <div className="inspection-message warning inspection-line">
                                Remove {title} and hide its pages?
                                <button className="workspace-control" onClick={() => confirmRemove('')}>Cancel</button>
                                <button className="workspace-control" onClick={() =>
                                    save(deleteSectionFromLayout(layout, index), 'Removed ' + title, [...excluded, ...items])}>Remove group</button>
                            </div>}
                            {!closed && (fixed ? <p>Definitions and resources discovered from the cluster.</p> :
                                !items.length ? <p>Drop pages here or select this group in a page’s menu.</p> :
                                items.map((item, i) => {
                                    const name = label(item);
                                    const Icon = menu[item].icon;
                                    return <ArrangeRow key={item} id={'page:' + item} name={name} position={{
                                        index: i, count: items.length, move: delta => move(item, id, i + delta),
                                    }}>
                                        <Icon/>
                                        <Name name={name} original={menu[item].label} onChange={next =>
                                            save(renameItemInLayout(layout, index, item, next, menu), 'Renamed ' + name)}/>
                                        {!available(item) && <small>Plugin off</small>}
                                        <select className="workspace-filter" value={id} aria-label={'Group for ' + name}
                                            onChange={e => move(item, e.target.value)}>
                                            {layout.filter(s => !FIXED_SECTION_IDS.has(s.id)).map(s =>
                                                <option key={s.id} value={s.id}>{s.title}</option>)}
                                        </select>
                                        <BooleanField label={'Show ' + name} value={!excluded.includes(item)}
                                            onChange={enabled => show([item], name, enabled)}/>
                                    </ArrangeRow>;
                                }))}
                        </div>;
                    })}
                </div>
                <RestorePane>
                    <div className="inspection-line"><h4>Hidden pages</h4><small>{hidden.flatMap(g => g.items).length}</small></div>
                    <input type="search" value={query} aria-label="Search hidden pages" className="workspace-filter"
                        placeholder="Search hidden pages" onChange={e => search(e.target.value)}/>
                    {!matched.length && <p>{hidden.length ? 'No matching pages' : 'Switch off a page or drag it here to hide it.'}</p>}
                    {matched.map(({ sectionId, title, items }) => <div key={sectionId}>
                        <div className="inspection-line">
                            <h4>{title}</h4>
                            <button className="inspection-link" onClick={() => show(items.map(i => i.id), title, true)}>Restore all ({items.length})</button>
                        </div>
                        {items.map(({ id }) => <ArrangeRow key={id} id={'hidden:' + id} name={label(id)}>
                            <span className="arrange-name">{label(id)}</span>
                            <button className="inspection-link" aria-label={'Restore ' + label(id)}
                                onClick={() => show([id], label(id), true)}>Restore</button>
                        </ArrangeRow>)}
                    </div>)}
                    <p role="status">{notice}</p>
                </RestorePane>
            </div>
            <DragOverlay dropAnimation={null}>{dragging && <div className="arrange-ghost">{dragging}</div>}</DragOverlay>
        </DndContext>
    </section>;
}
