import { JourneysService } from '../modules/journeys/journeys.service.js';

/**
 * Instantiates JourneysService backed by MongoJourneysStore and durable transactional outbox.
 */
export function createJourneysService(): JourneysService {
  return new JourneysService();
}
