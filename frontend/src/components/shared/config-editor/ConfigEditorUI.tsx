import { Suspense, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useConfig } from '~/context';
import { XMarkIcon, ArrowPathIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline';
import ConfigSidebar from './ConfigSidebar';
import SidebarLayoutEditor from './fields/SidebarLayoutEditor';
import ConfigSection from './ConfigSection';
import { PluginBoundary } from '~/plugins/PluginBoundary';
import PluginSettings from '~/plugins/PluginSettings';
import { usePlugins } from '~/plugins/PluginHost';
import { matchingPlugins } from '~/plugins/pluginSettingsModel';
import { usePluginManager } from '~/plugins/usePluginManager';
import { useSettingsPlugins } from '~/plugins/config';
import { searchFields } from '~/config/configSchema';
import SettingsReset from './SettingsReset';
import PerformancePreview from './PerformancePreview';
import AppearancePreview from './AppearancePreview';
import AppPreview from './AppPreview';
import LogPreview from './LogPreview';
import DebugPreview from './DebugPreview';
import { usePreferences } from './usePreferences';

export default function ConfigEditorUI({ onSwitchMode }: { onSwitchMode: (mode: string) => void }) {
    const { closeConfigEditor, configEditorTarget } = useConfig();
    const source = usePreferences();
    const { schema, values, change, changes } = source;
    const navigation = { ...schema, sidebar: { _meta: { label: 'Sidebar' } } };
    const active = useSettingsPlugins();
    const [activeSection, setActiveSection] = useState(() => {
        const target = configEditorTarget?.section;
        return target && Object.prototype.hasOwnProperty.call(navigation, target) ? target : 'app';
    });
    const [modified, setModified] = useState(0);
    const [reset, setReset] = useState(false);
    const [searchTerm, setSearchTerm] = useState('');
    const searchInputRef = useRef<HTMLInputElement>(null);
    const clearSearch = useCallback(() => setSearchTerm(''), []);

    useEffect(() => {
        const target = configEditorTarget?.section;
        if (target && Object.prototype.hasOwnProperty.call(navigation, target)) {
            setActiveSection(target);
            setSearchTerm('');
        }
    }, [configEditorTarget]);

    const { statuses } = usePlugins();
    const pluginManager = usePluginManager(statuses, activeSection === 'plugins' || !!searchTerm.trim());
    const catalog = pluginManager?.manager?.catalog;
    const searchResults = useMemo(() => {
        const term = searchTerm.trim();
        if (!term) return null;
        const found = searchFields(term, schema) ?? {};
        if (found.ui?.includes('sidebar.layout')) {
            found.ui = found.ui.filter(name => name !== 'sidebar.layout');
            if (!found.ui.length) delete found.ui;
            found.sidebar = ['*'];
        }
        if (!found.plugins) {
            const matches = matchingPlugins(statuses, term, catalog);
            if (matches.length) found.plugins = matches;
        }
        return found;
    }, [searchTerm, schema, statuses, catalog]);

    const onFieldChange = useCallback((path: string, value: unknown) => {
        change(path, value);
        setModified(n => n + 1);
    }, [change]);
    useEffect(() => {
        if (!modified) return;
        const timer = setTimeout(() => setModified(0), 1600);
        return () => clearTimeout(timer);
    }, [modified]);

    useEffect(() => {
        const key = (event: KeyboardEvent) => {
            if (reset) return;
            if ((event.metaKey || event.ctrlKey) && event.key === 'f') {
                event.preventDefault();
                event.stopPropagation();
                searchInputRef.current?.select();
            }
            if (event.key === 'Escape' && searchTerm) {
                if ((event.target instanceof Element && event.target.closest('[data-escape-scope]')) || document.querySelector('.arrange[data-dragging]')) return;
                event.preventDefault();
                event.stopPropagation();
                clearSearch();
            }
        };
        window.addEventListener('keydown', key, true);
        return () => window.removeEventListener('keydown', key, true);
    }, [reset, searchTerm, clearSearch]);

    useEffect(() => {
        if (!searchResults) return;
        const matches = Object.keys(searchResults);
        if (matches.length && !matches.includes(activeSection)) setActiveSection(matches[0]);
    }, [searchResults, activeSection]);

    const plugin = active.find(p => p.id === activeSection);
    const Section = plugin?.settings?.Section;
    const sectionProps = { config: values, onFieldChange, searchResults, editorTarget: configEditorTarget };
    const noMatches = !!searchResults && Object.keys(searchResults).length === 0;
    const preview = activeSection === 'app' ? <AppPreview/> :
        activeSection === 'debug' ? <DebugPreview/> :
        activeSection === 'logs' ? <LogPreview/> :
        activeSection === 'performance' ? <PerformancePreview/> :
        activeSection === 'ui' ? <AppearancePreview zoom={values.ui.zoomLevel} editMenu={() => {
            clearSearch();
            setActiveSection('sidebar');
        }}/> : null;

    return <div className="settings-workspace">
        <div className="settings-head">
            <h2>Settings</h2>
            <div className="settings-search">
                <MagnifyingGlassIcon/>
                <input ref={searchInputRef} type="text" value={searchTerm} aria-label="Search settings"
                    placeholder="Search settings  (⌘/Ctrl F)" onChange={e => setSearchTerm(e.target.value)}
                    autoComplete="off" spellCheck="false" data-form-type="other"/>
                {searchTerm && <button aria-label="Clear search" onClick={clearSearch}><XMarkIcon/></button>}
            </div>
            <div className="workspace-segment">
                <button aria-pressed="true">Visual</button>
                <button onClick={() => onSwitchMode('flat')}>Flat</button>
                <button onClick={() => onSwitchMode('json')}>JSON</button>
            </div>
            <button className="workspace-control" onClick={() => setReset(true)}><ArrowPathIcon/>Reset</button>
            <button className="workspace-control" aria-label="Close Settings" onClick={closeConfigEditor}><XMarkIcon/></button>
        </div>
        <div className="settings-main">
            <ConfigSidebar schema={navigation} activeSection={activeSection} onSectionChange={setActiveSection}
                changes={changes} searchResults={searchResults}/>
            {noMatches && <div className="flex-1 text-sm text-text py-8 text-center">
                <p role="status">No matching settings.</p>
                <button className="inspection-link mt-2" onClick={clearSearch}>Show all settings</button>
            </div>}
            <div hidden={noMatches} className="preference-content" key={activeSection}>
                {activeSection === 'sidebar' ? <SidebarLayoutEditor value={values.ui.sidebar}
                    onChange={next => onFieldChange('ui.sidebar', next)}/> :
                activeSection === 'plugins' ? <PluginSettings matches={searchResults?.plugins} clearSearch={clearSearch} desktop={pluginManager} /> : Section ? (
                    <Suspense fallback={<span>Opening settings…</span>}>
                        <PluginBoundary key={activeSection} name={plugin?.name ?? activeSection}>
                            <Section {...sectionProps} />
                        </PluginBoundary>
                    </Suspense>
                ) : (
                    <ConfigSection section={activeSection} sectionSchema={schema[activeSection]} {...sectionProps} preview={preview}/>
                )}
            </div>
        </div>
        <div className="settings-foot">
            <span role="status">{modified ? 'Changes applied' : activeSection === 'plugins' ? 'Plugin settings are managed separately' : 'Visual preferences save automatically'}</span>
            <span>{changes.length} {changes.length === 1 ? 'override' : 'overrides'}</span>
        </div>
        {reset && <SettingsReset source={source} close={() => setReset(false)}/>}
    </div>;
}
