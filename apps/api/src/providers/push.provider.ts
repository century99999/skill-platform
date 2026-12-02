import { Injectable, Logger } from '@nestjs/common';
import { ApiError } from '../common/http';
import { providerMode } from './account.providers';

export interface PushProvider {
  supportSos(eventId: string): Promise<void>;
}

class MockPushProvider implements PushProvider {
  private readonly logger = new Logger(MockPushProvider.name);

  async supportSos(eventId: string) {
    this.logger.log(`Support SOS saved event_id=${eventId}`);
  }
}

class RealPushProvider implements PushProvider {
  async supportSos() {
    throw new ApiError(50000, '消息推送未配置');
  }
}

@Injectable()
export class PushNotifications {
  readonly provider: PushProvider =
    providerMode('PUSH_PROVIDER', 'real') === 'mock'
      ? new MockPushProvider()
      : new RealPushProvider();
}
