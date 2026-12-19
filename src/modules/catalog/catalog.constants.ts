/** Fixed lists that rarely change, so they live in code rather than the database. */

export const LANGUAGES = [
  'English', 'Hindi', 'Bengali', 'Marathi', 'Telugu', 'Tamil', 'Gujarati', 'Urdu', 'Kannada',
  'Odia', 'Malayalam', 'Punjabi', 'Assamese', 'Maithili', 'Bhojpuri', 'Konkani', 'Sindhi',
  'Kashmiri', 'Nepali', 'Manipuri', 'Haryanvi', 'Rajasthani', 'Tulu',
] as const;

export const INDIAN_STATES = [
  'Andhra Pradesh', 'Arunachal Pradesh', 'Assam', 'Bihar', 'Chhattisgarh', 'Goa', 'Gujarat', 'Haryana',
  'Himachal Pradesh', 'Jharkhand', 'Karnataka', 'Kerala', 'Madhya Pradesh', 'Maharashtra', 'Manipur',
  'Meghalaya', 'Mizoram', 'Nagaland', 'Odisha', 'Punjab', 'Rajasthan', 'Sikkim', 'Tamil Nadu', 'Telangana',
  'Tripura', 'Uttar Pradesh', 'Uttarakhand', 'West Bengal',
  // Union territories
  'Andaman and Nicobar Islands', 'Chandigarh', 'Dadra and Nagar Haveli and Daman and Diu', 'Delhi',
  'Jammu and Kashmir', 'Ladakh', 'Lakshadweep', 'Puducherry',
] as const;

/** Platform-wide service price limits (₹100 to ₹10,00,000), in paise. */
export const PLATFORM_MIN_PRICE_PAISE = 100_00;
export const PLATFORM_MAX_PRICE_PAISE = 10_00_000_00;

export const DEFAULT_NICHES = [
  ['fashion', 'Fashion'], ['beauty', 'Beauty'], ['lifestyle', 'Lifestyle'], ['travel', 'Travel'],
  ['food', 'Food'], ['fitness', 'Fitness'], ['tech', 'Tech'], ['gaming', 'Gaming'],
  ['finance', 'Finance'], ['education', 'Education'], ['comedy', 'Comedy'], ['parenting', 'Parenting'],
  ['music', 'Music'], ['art', 'Art & Design'], ['automotive', 'Automotive'], ['pets', 'Pets'],
  ['sports', 'Sports'], ['health', 'Health & Wellness'], ['home', 'Home & Decor'], ['business', 'Business'],
] as const;

export const DEFAULT_SERVICE_CATEGORIES: Array<{
  slug: string;
  name: string;
  description: string;
  minPricePaise: number;
  maxPricePaise: number;
  requiresPosting?: boolean;
}> = [
  { slug: 'reel', name: 'Instagram Reel', description: 'A short video posted as a Reel on the creator\'s profile', minPricePaise: 500_00, maxPricePaise: PLATFORM_MAX_PRICE_PAISE },
  { slug: 'story', name: 'Instagram Story', description: 'One or more Story frames, usually with a link sticker', minPricePaise: PLATFORM_MIN_PRICE_PAISE, maxPricePaise: 5_00_000_00 },
  { slug: 'post', name: 'Feed Post', description: 'A single image post on the creator\'s feed', minPricePaise: 300_00, maxPricePaise: PLATFORM_MAX_PRICE_PAISE },
  { slug: 'carousel', name: 'Carousel Post', description: 'A multi-image or video carousel on the feed', minPricePaise: 300_00, maxPricePaise: PLATFORM_MAX_PRICE_PAISE },
  { slug: 'collab-post', name: 'Collab Post', description: 'A post published as an Instagram collab with the brand account', minPricePaise: 500_00, maxPricePaise: PLATFORM_MAX_PRICE_PAISE },
  { slug: 'live', name: 'Instagram Live', description: 'A live session featuring the brand or product', minPricePaise: 1_000_00, maxPricePaise: PLATFORM_MAX_PRICE_PAISE },
  { slug: 'ugc-video', name: 'UGC Video (no posting)', description: 'A video made for the brand to use on its own channels', minPricePaise: 500_00, maxPricePaise: 5_00_000_00, requiresPosting: false },
];
