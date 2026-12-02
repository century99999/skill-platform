import { Injectable } from '@nestjs/common';
import { ApiError } from '../common/http';
import { drivingMeters, type Coordinates } from '../modules/home/geo';
import { providerMode } from './account.providers';

export interface MapProvider {
  getDrivingMeters(from: Coordinates, to: Coordinates): Promise<number>;
}

class MockMapProvider implements MapProvider {
  async getDrivingMeters(from: Coordinates, to: Coordinates) {
    return drivingMeters(from, to);
  }
}

class CloudMapProvider implements MapProvider {
  async getDrivingMeters(): Promise<number> {
    throw new ApiError(50000, '地图服务未配置');
  }
}

@Injectable()
export class MapDistance {
  readonly provider: MapProvider =
    providerMode('MAP_PROVIDER', 'amap', 'tencent') === 'mock'
      ? new MockMapProvider()
      : new CloudMapProvider();
}
