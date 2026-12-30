import { getUrlBase } from '@/components/shared';
import { setSmartChartsPublicPath } from '@deriv-com/smartcharts-champion';

setSmartChartsPublicPath(getUrlBase('/js/smartcharts/'));
