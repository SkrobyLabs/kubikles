import { useAnchoredPopup } from './useAnchoredPopup';
import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { ChevronDownIcon, MagnifyingGlassIcon, PlusCircleIcon } from '@heroicons/react/24/outline';

export default function SearchSelect({
    options,
    value,
    onChange,
    placeholder = "Select...",
    className = "",
    multiSelect = false,
    // For object options: provide these to extract value/label
    getOptionValue = null,  // (option) => string value
    getOptionLabel = null,  // (option) => string label for display
    renderOption = null,    // (option, isSelected) => ReactNode for custom rendering
    disabled = false,
    onOpen = null,          // Callback when dropdown opens
    preserveOrder = false,  // If true, don't sort alphabetically (preserve input order)
    searchable = true,      // If false, hide the search input (for simple dropdowns)
    // Multi-select customization
    multiSelectLabels = null, // { all: "All Items", count: (n) => `${n} items selected` }
    optionAttributes = null, // (option) => extra DOM attributes of the option row (data-*)
    // Opt-in (single-select only): picking an option with Ctrl or Shift held calls this
    // instead of onChange. The hovered option shows a plus icon while the key is held.
    onModifierSelect = null,
    modifierHint = 'Add',   // Tooltip of the plus icon
}: {
    options: any[];
    value: any;
    onChange: any;
    placeholder?: string;
    className?: string;
    multiSelect?: boolean;
    getOptionValue?: ((option: any) => string) | null;
    getOptionLabel?: ((option: any) => string) | null;
    renderOption?: ((option: any, isSelected: boolean, close: () => void) => React.ReactNode) | null;
    disabled?: boolean;
    onOpen?: (() => void | Promise<void>) | null;
    preserveOrder?: boolean;
    searchable?: boolean;
    multiSelectLabels?: { all: string; count: (n: number) => string } | null;
    optionAttributes?: ((option: any) => Record<string, string>) | null;
    onModifierSelect?: ((value: any) => void) | null;
    modifierHint?: string;
}) {
    const [isOpen, setIsOpen] = useState(false);
    const [searchTerm, setSearchTerm] = useState("");
    const modifierEnabled = !!onModifierSelect && !multiSelect;
    const [modifierHeld, setModifierHeld] = useState(false);
    const [hoveredValue, setHoveredValue] = useState<any>(undefined);
    const wrapperRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const trigger = useRef<HTMLButtonElement>(null);
    const list = useRef<HTMLDivElement>(null);
    const popup = useRef<HTMLDivElement>(null);
    useAnchoredPopup(isOpen, trigger, popup, { matchWidth: 208, maxHeight: 272, onAnchorHidden: () => setIsOpen(false) });
    const [active, setActive] = useState<unknown>();

    // Helper to get the value from an option (for comparison)
    const getValueFromOption = (option: any) => {
        if (getOptionValue) return getOptionValue(option);
        return option;
    };

    // Helper to get display label for an option
    const getDisplayLabel = (option: any): string => {
        if (getOptionLabel) return getOptionLabel(option);
        return option === '' ? 'All Namespaces' : String(option);
    };

    // Default labels for multi-select (namespace-centric for backward compatibility)
    const defaultLabels = { all: 'All Namespaces', count: (n: number) => `${n} namespaces selected` };
    const labels = multiSelectLabels || defaultLabels;

    // Helper to get display value for multi-select
    const getMultiSelectDisplay = () => {
        if (!value || value.length === 0) {
            return placeholder;
        }
        // Check for "all" marker
        if (value.includes('*')) {
            return labels.all;
        }
        if (value.length === 1) {
            return getDisplayLabel(value[0]);
        }
        return labels.count(value.length);
    };

    useEffect(() => {
        if (!isOpen) return;
        function handleClickOutside(event: Event) {
            if (wrapperRef.current && !wrapperRef.current.contains(event.target as Node)) {
                setIsOpen(false);
            }
        }
        document.addEventListener("mousedown", handleClickOutside);
        document.addEventListener("focusin", handleClickOutside);
        return () => {
            document.removeEventListener("mousedown", handleClickOutside);
            document.removeEventListener("focusin", handleClickOutside);
        };
    }, [isOpen]);

    useEffect(() => {
        if (isOpen) {
            (inputRef.current || list.current?.querySelector<HTMLElement>('[role="option"]'))?.focus();
        } else {
            setSearchTerm("");
            setActive(undefined);
        }
    }, [isOpen]);

    // Track Ctrl/Shift while the list is open, so the hovered option can show the plus icon.
    useEffect(() => {
        if (!modifierEnabled || !isOpen) {
            setModifierHeld(false);
            setHoveredValue(undefined);
            return;
        }
        const update = (event: KeyboardEvent) => setModifierHeld(event.ctrlKey || event.shiftKey);
        const reset = () => setModifierHeld(false);
        window.addEventListener('keydown', update);
        window.addEventListener('keyup', update);
        window.addEventListener('blur', reset);
        return () => {
            window.removeEventListener('keydown', update);
            window.removeEventListener('keyup', update);
            window.removeEventListener('blur', reset);
        };
    }, [modifierEnabled, isOpen]);

    const isOptionSelected = useCallback((option: any) => {
        const optionValue = getValueFromOption(option);
        if (!multiSelect) {
            return optionValue === value;
        }
        return Array.isArray(value) && value.includes(optionValue);
    }, [getValueFromOption, multiSelect, value]);

    // Memoize filtered/sorted options (computed once per search/value change)
    const filteredOptions = useMemo(() => {
        const lowerSearch = searchTerm.toLowerCase();
        const filtered = options.filter((option: any) =>
            getDisplayLabel(option).toLowerCase().includes(lowerSearch)
        );

        // If preserveOrder is true, keep the original order (just filter, don't sort)
        if (preserveOrder) {
            return filtered;
        }

        // Default: sort with selected first, then alphabetically
        return filtered.sort((a: any, b: any) => {
            const aSelected = isOptionSelected(a);
            const bSelected = isOptionSelected(b);
            if (aSelected && !bSelected) return -1;
            if (!aSelected && bSelected) return 1;
            return getDisplayLabel(a).localeCompare(getDisplayLabel(b));
        });
    }, [options, searchTerm, isOptionSelected, getDisplayLabel, preserveOrder]);

    // Memoize "all namespaces" (non-empty options) - used in multiple places
    const allNamespaces = useMemo(() => options.map(getValueFromOption).filter(value => value !== ''), [options, getValueFromOption]);

    // Memoize non-empty filtered options - used in rendering
    const nonEmptyFilteredOptions = useMemo(
        () => multiSelect ? filteredOptions.filter((opt: any) => getValueFromOption(opt) !== '') : filteredOptions,
        [filteredOptions, getValueFromOption, multiSelect]
    );

    // Memoize selection state for "All Namespaces" checkbox
    // Use Set for O(1) lookups instead of O(n) array.includes()
    const allSelectionState = useMemo(() => {
        const currentValue = Array.isArray(value) ? value : [];
        const currentValueSet = new Set(currentValue);
        const allNamespacesSet = new Set(allNamespaces);
        const hasAllMarker = currentValueSet.has('*');
        const allSelected = hasAllMarker || (allNamespaces.length > 0 && allNamespaces.every((ns: any) => currentValueSet.has(ns)));
        const someSelected = currentValue.some((v: any) => allNamespacesSet.has(v) || v === '*');
        return { allSelected, someSelected, indeterminate: someSelected && !allSelected };
    }, [value, allNamespaces]);

    // Memoize selection state for "Select all matching" checkbox (when searching)
    // Use Set for O(1) lookups instead of O(n) array.includes()
    const matchingSelectionState = useMemo(() => {
        const currentValue = Array.isArray(value) ? value : [];
        const currentValueSet = new Set(currentValue);
        const matchingNamespaces = nonEmptyFilteredOptions.map((opt: any) => typeof opt === 'string' ? opt : getValueFromOption(opt));
        const matchingNamespacesSet = new Set(matchingNamespaces);
        const allSelected = matchingNamespaces.length > 0 && matchingNamespaces.every((ns: any) => currentValueSet.has(ns));
        const someSelected = currentValue.some((v: any) => matchingNamespacesSet.has(v));
        return { allSelected, someSelected, indeterminate: someSelected && !allSelected, matchingNamespaces };
    }, [value, nonEmptyFilteredOptions, getValueFromOption]);

    const closeAndFocus = () => {
        setIsOpen(false);
        trigger.current?.focus({ preventScroll: true });
    };

    const handleOptionClick = (option: any, event: React.MouseEvent | React.KeyboardEvent) => {
        const optionValue = getValueFromOption(option);

        if (modifierEnabled && event && (event.ctrlKey || event.shiftKey)) {
            closeAndFocus();
            onModifierSelect!(optionValue);
            return;
        }

        if (!multiSelect) {
            closeAndFocus();
            onChange(optionValue);
            return;
        }

        // Multi-select logic
        const currentValue = Array.isArray(value) ? value : [];
        const isSelected = currentValue.includes(optionValue);

        // If "All Namespaces" (*) is selected and user clicks an individual namespace,
        // replace the selection with just that namespace
        if (currentValue.includes('*') && optionValue !== '*') {
            onChange([optionValue]);
            return;
        }

        if (isSelected) {
            onChange(currentValue.filter((v: any) => v !== optionValue));
        } else {
            onChange([...currentValue, optionValue]);
        }
    };

    // Find the selected option object for display (when using object options)
    const getSelectedOptionDisplay = () => {
        if (multiSelect) return getMultiSelectDisplay();
        if (value === undefined || value === null) return placeholder;

        // If using object options, find the matching option
        if (getOptionValue) {
            const selectedOption = options.find((opt: any) => getValueFromOption(opt) === value);
            return selectedOption ? getDisplayLabel(selectedOption) : placeholder;
        }

        // For string options: if value is empty and not in options, show placeholder
        if (value === '' && !options.includes('')) {
            return placeholder;
        }

        return getDisplayLabel(value);
    };

    const handleToggle = () => {
        if (disabled) return;
        const willOpen = !isOpen;
        setIsOpen(willOpen);
        if (willOpen && onOpen) {
            onOpen();
        }
    };

    const tabStop = Math.max(0, nonEmptyFilteredOptions.findIndex(option => getValueFromOption(option) === active));

    function navigate(event: React.KeyboardEvent<HTMLDivElement>) {
        if (disabled || event.defaultPrevented || event.nativeEvent.isComposing) return;
        const key = event.key;
        const arrow = key === 'ArrowDown' || key === 'ArrowUp';
        if (!isOpen) {
            if (arrow) {
                event.preventDefault();
                event.stopPropagation();
                handleToggle();
            }
            return;
        }
        if (key === 'Escape') {
            event.stopPropagation();
            event.preventDefault();
            closeAndFocus();
            return;
        }
        const items = Array.from(list.current?.querySelectorAll<HTMLElement>('[role="option"]') || []);
        if (!items.length) return;
        const index = items.indexOf(event.target as HTMLElement);
        if (arrow || (index >= 0 && (key === 'Home' || key === 'End'))) {
            event.preventDefault();
            event.stopPropagation();
            const next = key === 'Home' ? 0 : key === 'End' ? items.length - 1 :
                key === 'ArrowDown' ? (index + 1) % items.length : index <= 0 ? items.length - 1 : index - 1;
            items[next].focus();
        } else if ((index >= 0 && (key === 'Enter' || key === ' ')) || (key === 'Enter' && event.target === inputRef.current)) {
            event.preventDefault();
            event.stopPropagation();
            handleOptionClick(nonEmptyFilteredOptions[Math.max(0, index)], event);
        }
    }

    const all = searchTerm ? matchingSelectionState : allSelectionState;
    const toggleGroup = () => {
        if (!searchTerm) {
            onChange(all.someSelected ? [] : ['*']);
            return;
        }
        const current = Array.isArray(value) ? value.filter(v => v !== '*') : [];
        const { matchingNamespaces } = matchingSelectionState;
        onChange(all.someSelected
            ? current.filter(v => !matchingNamespaces.includes(v))
            : [...new Set([...current, ...matchingNamespaces])]);
    };

    return (
        <div className={`relative no-drag ${className}`} ref={wrapperRef} onKeyDown={navigate}>
            <button
                type="button" ref={trigger} aria-haspopup="listbox" aria-expanded={isOpen}
                onClick={handleToggle}
                disabled={disabled}
                className={`w-full flex items-center justify-between px-3 py-2 bg-surface border border-border rounded text-sm text-text transition-colors ${
                    disabled
                        ? 'opacity-50 cursor-not-allowed'
                        : 'hover:border-primary focus:outline-none focus:border-primary'
                }`}
            >
                <span className="truncate">
                    {getSelectedOptionDisplay()}
                </span>
                <ChevronDownIcon className="h-4 w-4 text-gray-400 ml-2 shrink-0" />
            </button>

            {isOpen && (
                <div ref={popup} className="fixed z-50 bg-surface border border-border rounded-md shadow-lg flex flex-col overflow-auto overscroll-contain">
                    {(searchable || multiSelect) && (
                    <div className="p-2 border-b border-border sticky top-0 bg-surface">
                        {searchable && (
                        <div className="relative">
                            <MagnifyingGlassIcon className="pointer-events-none h-4 w-4 text-gray-400 absolute left-2 top-1/2 transform -translate-y-1/2" />
                            <input
                                autoCapitalize="off"
                                ref={inputRef}
                                type="text"
                                className="w-full bg-background border border-border rounded pl-8 pr-2 py-1 text-sm text-text focus:outline-none focus:border-primary"
                                placeholder="Search..."
                                aria-label={`Search · ${placeholder.replace(/\.{3}$/, '')}`}
                                value={searchTerm}
                                onChange={event => { setSearchTerm(event.target.value); setActive(undefined); }}
                                onClick={(e) => e.stopPropagation()}
                                autoComplete="off"
                                autoCorrect="off"
                                spellCheck="false"
                            />
                        </div>
                        )}
                        {multiSelect && (!searchTerm || nonEmptyFilteredOptions.length > 0) && (
                            <label className="w-full mt-2 pl-1 pr-3 py-2 text-sm bg-primary/10 text-primary rounded hover:bg-primary/20 cursor-pointer flex items-center gap-2">
                                <input type="checkbox" checked={all.allSelected}
                                    ref={el => { if (el) el.indeterminate = all.indeterminate; }}
                                    onChange={toggleGroup} />
                                <span>{searchTerm ? `Select all matching (${nonEmptyFilteredOptions.length})` : `${labels.all} (${allNamespaces.length})`}</span>
                            </label>
                        )}
                    </div>
                    )}
                    <div className="overflow-y-auto flex-auto min-h-10" ref={list} role="listbox" aria-label={placeholder}
                        aria-multiselectable={multiSelect || undefined}>
                        {nonEmptyFilteredOptions.length > 0 ? (
                            nonEmptyFilteredOptions.map((option, index) => {
                                const optionValue = getValueFromOption(option);
                                const modifierHandlers = modifierEnabled ? {
                                    onMouseEnter: (e: React.MouseEvent) => {
                                        setHoveredValue(optionValue);
                                        setModifierHeld(e.ctrlKey || e.shiftKey);
                                    },
                                    onMouseMove: (e: React.MouseEvent) => setModifierHeld(e.ctrlKey || e.shiftKey),
                                    onMouseLeave: () => setHoveredValue((v: any) => (v === optionValue ? undefined : v)),
                                    // Shift+click would extend the text selection.
                                    onMouseDown: (e: React.MouseEvent) => { if (e.shiftKey) e.preventDefault(); },
                                    // macOS turns Ctrl+click into a contextmenu event instead of a click.
                                    onContextMenu: (e: React.MouseEvent) => {
                                        if (!e.ctrlKey) return;
                                        e.preventDefault();
                                        handleOptionClick(option, e);
                                    },
                                } : null;
                                const showAddIcon = modifierEnabled && modifierHeld && hoveredValue === optionValue;
                                return (
                                <div
                                    {...(optionAttributes ? optionAttributes(option) : null)}
                                    {...modifierHandlers}
                                    key={optionValue ?? '__all__'}
                                    role="option"
                                    aria-selected={isOptionSelected(option)}
                                    tabIndex={index === tabStop ? 0 : -1}
                                    onFocus={() => setActive(optionValue)}
                                    className={`px-3 py-2 text-sm cursor-pointer hover:bg-primary/10 focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary flex items-center gap-2 ${isOptionSelected(option) ? 'text-primary font-medium' : 'text-text'}`}
                                    onClick={(e) => handleOptionClick(option, e)}
                                >
                                    {multiSelect && (
                                        <span aria-hidden="true" className="w-4 h-4 grid place-items-center border border-border rounded text-xs">
                                            {isOptionSelected(option) ? '✓' : ''}
                                        </span>
                                    )}
                                    {renderOption ? (
                                        renderOption(option, isOptionSelected(option), closeAndFocus)
                                    ) : (
                                        <span className="flex-1 min-w-0 break-words">{getDisplayLabel(option)}</span>
                                    )}
                                    {showAddIcon && (
                                        <span title={modifierHint} aria-label={modifierHint} data-testid="search-select-add-icon" className="shrink-0">
                                            <PlusCircleIcon className="h-4 w-4 text-primary" />
                                        </span>
                                    )}
                                </div>
                                );
                            })
                        ) : (
                            <div className="px-3 py-2 text-sm text-gray-500 text-center">
                                No results found
                            </div>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}
