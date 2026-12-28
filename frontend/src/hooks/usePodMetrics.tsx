import { GetLivePodMetrics } from 'wailsjs/go/app/App';
import { transformPodMetrics } from '../utils/metricsTransform';
import { useLiveMetrics } from './useLiveMetrics';

export function usePodMetrics(isVisible: boolean, isReady = true, autoPoll = true) {
    return useLiveMetrics(GetLivePodMetrics, transformPodMetrics, isVisible, isReady, autoPoll);
}
