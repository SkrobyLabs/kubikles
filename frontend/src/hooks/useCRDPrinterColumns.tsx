import { useRelated } from '~/components/shared/inspection/related';
import { GetCRDViewInfo } from 'wailsjs/go/app/App';

export interface CRDPrinterColumn {
    name: string;
    type: string;
    description?: string;
    jsonPath: string;
    format?: string;
    priority?: number;
}

type Definition = { served: string[]; storage: string; columns: CRDPrinterColumn[]; namespaced: boolean };

export function useCRDPrinterColumns(group: string, version: string, resource: string, isVisible: boolean) {
    const read = useRelated<Definition>([group, version, resource].join('/'), isVisible && !!group && !!version && !!resource,
        () => GetCRDViewInfo(group, version, resource));
    return { read, columns: read.value?.columns || [], served: read.value?.served || [], storage: read.value?.storage };
}
