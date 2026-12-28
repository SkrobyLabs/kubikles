import { Suspense, useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useConfig } from '~/context';
import { XMarkIcon, MagnifyingGlassIcon } from '@heroicons/react/24/outline';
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
import SettingsHeader, { type Navigate } from './SettingsHeader';
import PerformancePreview from './PerformancePreview';
import AppearancePreview from './AppearancePreview';
import KubernetesSettings from './KubernetesSettings';
import AppPreview from './AppPreview';
import LogPreview from './LogPreview';
import DebugPreview from './DebugPreview';
import type { PreferenceSource } from './usePreferences';

export default function ConfigEditorUI({ source, navigate, path }: { source: PreferenceSource; navigate: Navigate; path?: string }) {
    const { configEditorTarget } = useConfig();
    const initial = path?.startsWith('ui.sidebar.') ? 'sidebar' : path?.split('.')[0];
    const targetRef = useRef(configEditorTarget);
    const content = useRef<HTMLDivElement>(null);
    const { schema, values, change, changes } = source;
    const navigation = { ...schema, sidebar: { _meta: { label: 'Sidebar' } } };
    const active = useSettingsPlugins();
    const [activeSection, setActiveSection] = useState(() => {
        const target = configEditorTarget?.section;
        if (initial && Object.prototype.hasOwnProperty.call(navigation, initial)) return initial;
        return target && Object.prototype.hasOwnProperty.call(navigation, target) ? target : 'app';
    });
    const [modified, setModified] = useState(0);
    const [searchTerm, setSearchTerm] = useState('');
    const searchInputRef = useRef<HTMLInputElement>(null);
    const clearSearch = useCallback(() => setSearchTerm(''), []);

    useEffect(() => {
        if (targetRef.current === configEditorTarget) return;
        targetRef.current = configEditorTarget;
        const target = configEditorTarget?.section;
        if (target && Object.prototype.hasOwnProperty.call(navigation, target)) {
            setActiveSection(target);
            setSearchTerm('');
        }
    }, [configEditorTarget]);

    useEffect(() => {
        if (!path || !content.current) return;
        const row = path.startsWith('ui.sidebar.') ? 'ui.sidebar.layout' : path;
        const container = content.current;
        const find = () => {
            const match = [...container.querySelectorAll<HTMLElement>('[data-setting]')].find(el => el.dataset.setting === row);
            if (!match) return false;
            match.scrollIntoView({ block: 'center' });
            match.tabIndex = -1;
            match.focus({ preventScroll: true });
            return true;
        };
        if (find()) return;
        const observer = new MutationObserver(() => { if (find()) observer.disconnect(); });
        observer.observe(container, { childList: true, subtree: true });
        return () => observer.disconnect();
    }, [path]);

    const { statuses } = usePlugins();
    const pluginManager = usePluginManager(statuses, activeSection === 'plugins' || !!searchTerm.trim());
    const catalog = pluginManager?.manager?.catalog;
    const searchResults = useMemo(() => {
        const term = searchTerm.trim();
        if (!term) return null;
        const found = searchFields(term, schema) ?? {};
        if (found.ui?.some(key => key.startsWith('sidebar.'))) {
            found.ui = found.ui.filter(name => !name.startsWith('sidebar.'));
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
            if (document.querySelector('.preference-reset-dialog[open]')) return;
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
    }, [searchTerm, clearSearch]);

    useEffect(() => {
        if (!searchResults) return;
        const matches = Object.keys(searchResults);
        if (matches.length && !matches.includes(activeSection)) setActiveSection(matches[0]);
    }, [searchResults, activeSection]);

    const plugin = active.find(p => p.id === activeSection);
    const Section = plugin?.settings?.Section;
    const sectionProps = { config: values, onFieldChange, searchResults, editorTarget: configEditorTarget, focusPath: path };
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
        <SettingsHeader navigate={navigate} mode="ui">
            <div className="settings-search">
                <MagnifyingGlassIcon/>
                <input ref={searchInputRef} type="text" value={searchTerm} aria-label="Search settings"
                    placeholder="Search settings  (⌘/Ctrl F)" onChange={e => setSearchTerm(e.target.value)}
                    autoComplete="off" spellCheck="false" data-form-type="other"/>
                {searchTerm && <button aria-label="Clear search" onClick={clearSearch}><XMarkIcon/></button>}
            </div>
        </SettingsHeader>
        <div className="settings-main">
            <ConfigSidebar schema={navigation} activeSection={activeSection} onSectionChange={setActiveSection}
                changes={changes} searchResults={searchResults}/>
            {noMatches && <div className="flex-1 text-sm text-text py-8 text-center">
                <p role="status">No matching settings.</p>
                <button className="inspection-link mt-2" onClick={clearSearch}>Show all settings</button>
            </div>}
            <div ref={content} hidden={noMatches} className="preference-content" key={activeSection}>
                {activeSection === 'kubernetes' ? <KubernetesSettings {...sectionProps} focus={path}/> :
                activeSection === 'sidebar' ? <SidebarLayoutEditor value={values.ui.sidebar}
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
    </div>;
}
