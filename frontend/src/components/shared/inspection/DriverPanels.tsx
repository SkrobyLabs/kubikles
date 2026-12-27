import React, { useMemo, useState } from 'react';
import { ListCSINodes, ListCSIDrivers, ListNodes, ListStorageClasses } from 'wailsjs/go/app/App';
import { ObjectLink } from './ObjectLink';
import { ResultTable } from './ResultTable';
import { ReadNotice, useRelated } from './related';
import { lifecycleMode, registrationGrid } from './storage';

type Group = { read: () => Promise<any[]> };

export function DriverCoverage({ read }: Group) {
    const drivers = useRelated<any[]>('filtered drivers', true, read);
    const classes = useRelated<any[]>('dependent classes', true, () => ListStorageClasses(''));
    return <section className="inspection-card">
        <h3>Declared lifecycle support</h3>
        <p className="inspection-message">Inspect a driver for registration by node. An undeclared mode list leaves explicit support unknown.</p>
        <ReadNotice state={drivers} resource="drivers" />
        <ReadNotice state={classes} resource="storage classes" />
        {drivers.value && <ResultTable title="Declared lifecycle support" rows={drivers.value}
            headers={['Driver', 'Persistent', 'Ephemeral', 'Dependent classes']}
            render={driver => {
                const dependent = (classes.value || []).filter(sc => sc.provisioner === driver.metadata.name);
                return <tr key={driver.metadata.uid}>
                    <td><ObjectLink kind="CSIDriver" item={driver} /></td>
                    <td>{lifecycleMode(driver, 'Persistent')}</td><td>{lifecycleMode(driver, 'Ephemeral')}</td>
                    <td>{classes.error || classes.loading ? 'Unknown' : dependent.length ?
                        dependent.map(sc => <p key={sc.metadata.uid}><ObjectLink kind="StorageClass" item={sc} /></p>) : 'None'}</td>
                </tr>;
            }} />}
    </section>;
}

function Matrix({ registrations, nodes, driverNames, only }: {
    registrations: any[]; nodes?: any[]; driverNames: string[]; only?: string;
}) {
    const grid = useMemo(() => registrationGrid(nodes, registrations, driverNames), [nodes, registrations, driverNames]);
    const [query, setQuery] = useState('');
    const [gaps, setGaps] = useState(false);
    const [active, select] = useState<{ name: string; driver: string }>();
    const drivers = only ? [only] : grid.drivers;
    const rows = grid.rows.filter(row => row.name.includes(query.trim()) && (!gaps || drivers.some(d => !row.drivers.has(d))));
    const registration = active && grid.rows.find(row => row.name === active.name)?.drivers.get(active.driver);
    return <>
        <div className="inspection-line">
            <input type="search" aria-label="Filter registration nodes" placeholder="Filter nodes" className="data-field"
                value={query} onChange={e => setQuery(e.target.value)} />
            <button className="workspace-control" aria-pressed={gaps} onClick={() => setGaps(!gaps)}>Gaps only</button>
        </div>
        <p className="inspection-message">Cells show allocatable volume limits. Select a registration to inspect topology. Current attachment usage is unknown.</p>
        {registration && <div className="inspection-card bg-background" aria-live="polite">
            <div className="inspection-line">
                <ObjectLink kind="CSIDriver" name={active?.driver} /> on {active?.name}
                <button className="inspection-link" onClick={() => select(undefined)}>Close registration</button>
            </div>
            <p className="inspection-message">Node ID · {registration.nodeID || 'Unknown'}</p>
            <p className="inspection-message">Topology keys · {registration.topologyKeys?.join(', ') || 'None declared'}</p>
            <p className="inspection-message">Volume limit · {registration.allocatable?.count ?? 'Unspecified'}</p>
        </div>}
        <ResultTable title="Driver registrations" key={query + gaps} rows={rows}
            headers={['Node', ...drivers]}
            render={row => <tr key={row.name}>
                <td>{row.registration ? <ObjectLink kind="CSINode" item={row.registration} /> : <ObjectLink kind="Node" item={row.node} />}</td>
                {drivers.map(driver => {
                    const cell = row.drivers.get(driver);
                    return <td key={driver}>{cell ? <button className="workspace-control"
                        aria-label={`${driver} on ${row.name} · ${cell.allocatable?.count ?? 'limit unknown'}`}
                        aria-pressed={active?.name === row.name && active.driver === driver}
                        onClick={() => select({ driver, name: row.name })}>
                        {cell.allocatable?.count ?? 'Registered · limit unknown'}
                    </button> : <span className="inspection-warning">{row.registration ? 'Not registered' : 'No CSINode'}</span>}</td>;
                })}
            </tr>} />
    </>;
}

export function DriverRegistration({ driver }: { driver: any }) {
    const name = driver.metadata.name;
    const classes = useRelated<any[]>('classes/' + name, true, () => ListStorageClasses(''));
    const nodes = useRelated<any[]>('visible nodes', true, () => ListNodes(''));
    const registrations = useRelated<any[]>('visible registrations', true, () => ListCSINodes(''));
    const dependent = (classes.value || []).filter(sc => sc.provisioner === name);
    return <section className="inspection-card">
        <h3>Dependent classes and registration</h3>
        <ReadNotice state={classes} resource="storage classes" />
        <div className="inspection-line">
            {dependent.map(sc => <ObjectLink kind="StorageClass" key={sc.metadata.uid} item={sc} />)}
            {classes.value && !dependent.length && <span className="inspection-message">No matching classes.</span>}
        </div>
        <ReadNotice state={nodes} resource="nodes" />
        <ReadNotice state={registrations} resource="CSI nodes" />
        {registrations.value && <Matrix nodes={nodes.value} registrations={registrations.value} driverNames={[name]} only={name} />}
    </section>;
}

export function RegisteredDrivers({ item }: { item: any }) {
    return <section className="inspection-card">
        <div className="inspection-line"><h3>Node registration</h3><ObjectLink kind="Node" name={item.metadata.name}>Inspect node</ObjectLink></div>
        <div className="inspection-line">
            {(item.spec?.drivers || []).map((d: any) => <ObjectLink kind="CSIDriver" name={d.name} key={d.name} />)}
        </div>
    </section>;
}

export function NodeMatrix({ read }: Group) {
    const registrations = useRelated<any[]>('filtered registrations', true, read);
    const drivers = useRelated<any[]>('visible drivers', true, () => ListCSIDrivers(''));
    return <section className="inspection-card">
        <h3>Registrations on listed CSI nodes</h3>
        <ReadNotice state={drivers} resource="driver declarations" />
        <ReadNotice state={registrations} resource="CSI nodes" />
        {registrations.value && <Matrix registrations={registrations.value}
            driverNames={(drivers.value || []).map(d => d.metadata.name)} />}
    </section>;
}
