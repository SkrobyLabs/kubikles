import { GetLiveNodeMetrics } from 'wailsjs/go/app/App';
import { transformNodeMetrics } from '../utils/metricsTransform';
import { useLiveMetrics } from './useLiveMetrics';

export function useNodeMetrics(isVisible: boolean, isReady = true, autoPoll = true) {
    return useLiveMetrics(GetLiveNodeMetrics, transformNodeMetrics, isVisible, isReady, autoPoll);
}
