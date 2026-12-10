import { Injectable } from '@nestjs/common';
import { requiredEnv } from '../common/env';
import { drivingMeters, type Coordinates } from '../modules/home/geo';
import { providerMode } from './account.providers';

type DrivingDistance = { meters: number; fallback: boolean };

export interface MapProvider {
  getDrivingMeters(from: Coordinates, to: Coordinates): Promise<DrivingDistance>;
}

class MockMapProvider implements MapProvider {
  async getDrivingMeters(from: Coordinates, to: Coordinates) {
    return { meters: drivingMeters(from, to), fallback: false };
  }
}

export class TencentMapProvider implements MapProvider {
  constructor(
    private readonly key: string = requiredEnv('TENCENT_MAP_API_KEY'),
    private readonly transport: typeof fetch = fetch,
  ) {}

  async getDrivingMeters(from: Coordinates, to: Coordinates) {
    try {
      const url = new URL('https://apis.map.qq.com/ws/direction/v1/driving/');
      url.searchParams.set('from', `${from.lat},${from.lng}`);
      url.searchParams.set('to', `${to.lat},${to.lng}`);
      url.searchParams.set('key', this.key);
      const response = await this.transport(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(2000),
      });
      if (!response.ok) throw new Error('Unexpected map HTTP status');
      const result = (await response.json()) as {
        status?: number;
        result?: { routes?: Array<{ distance?: number }> };
      };
      const meters = result?.result?.routes?.[0]?.distance;
      if (
        result?.status !== 0 ||
        typeof meters !== 'number' ||
        !Number.isSafeInteger(meters) ||
        meters < 0
      )
        throw new Error('Invalid map response');
      return { meters, fallback: false };
    } catch {
      return { meters: drivingMeters(from, to), fallback: true };
    }
  }
}

@Injectable()
export class MapDistance {
  readonly provider: MapProvider =
    providerMode('MAP_PROVIDER', 'tencent') === 'mock'
      ? new MockMapProvider()
      : new TencentMapProvider();
}
