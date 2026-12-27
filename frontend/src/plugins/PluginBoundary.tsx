import { Component, type ReactNode } from 'react';

// A failing contribution must not replace the whole editor or application.
// This catches render and lazy-import failures. Bundled JS is still trusted.
export class PluginBoundary extends Component<{ children: ReactNode; name: string }> {
    state = { failed: false };

    static getDerivedStateFromError() {
        return { failed: true };
    }

    render() {
        if (!this.state.failed) return this.props.children;
        return (
            <span role="alert" className="inline-flex items-center gap-2 p-2 text-xs text-amber-400">
                {this.props.name} could not be displayed.
                <button type="button" className="underline" onClick={() => this.setState({ failed: false })}>Retry</button>
            </span>
        );
    }
}
