import en from '@/messages/en-US/EuroPayments.json';
import pt from '@/messages/pt-PT/EuroPayments.json';
import es from '@/messages/es-ES/EuroPayments.json';
import fr from '@/messages/fr-FR/EuroPayments.json';
import de from '@/messages/de-DE/EuroPayments.json';

export const euroCopy = (locale: string) =>
  ({ 'en-US': en, 'pt-PT': pt, 'es-ES': es, 'fr-FR': fr, 'de-DE': de })[locale] ?? en;
