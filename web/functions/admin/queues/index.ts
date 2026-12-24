import { proxyToApi, type ProxyContext } from '../../../edge/apiProxy';

export const onRequest = (context: ProxyContext): Promise<Response> => proxyToApi(context);
