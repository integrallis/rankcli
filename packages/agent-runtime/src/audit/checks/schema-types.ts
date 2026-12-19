/**
 * schema.org's Organization and LocalBusiness type trees, flattened. A site marks itself up as
 * the most specific type that fits (a plumber is a `Plumber`, which is a
 * HomeAndConstructionBusiness, a LocalBusiness and an Organization), so a check that only
 * accepts "Organization" or "LocalBusiness" calls a correctly marked-up business entity-less
 * (rankcli #34, item 5). Source: https://schema.org/Organization and https://schema.org/LocalBusiness.
 */

export const LOCAL_BUSINESS_TYPES: ReadonlySet<string> = new Set([
  'LocalBusiness',
  'AnimalShelter', 'ArchiveOrganization', 'ChildCare', 'Dentist', 'DryCleaningOrLaundry',
  'EmploymentAgency', 'InternetCafe', 'Library', 'ProfessionalService', 'RadioStation',
  'RealEstateAgent', 'RecyclingCenter', 'SelfStorage', 'ShoppingCenter', 'TelevisionStation',
  'TouristInformationCenter', 'TravelAgency',
  // AutomotiveBusiness
  'AutomotiveBusiness', 'AutoBodyShop', 'AutoDealer', 'AutoPartsStore', 'AutoRental', 'AutoRepair',
  'AutoWash', 'GasStation', 'MotorcycleDealer', 'MotorcycleRepair',
  // EmergencyService
  'EmergencyService', 'FireStation', 'Hospital', 'PoliceStation',
  // EntertainmentBusiness
  'EntertainmentBusiness', 'AdultEntertainment', 'AmusementPark', 'ArtGallery', 'Casino',
  'ComedyClub', 'MovieTheater', 'NightClub',
  // FinancialService
  'FinancialService', 'AccountingService', 'AutomatedTeller', 'BankOrCreditUnion', 'InsuranceAgency',
  // FoodEstablishment
  'FoodEstablishment', 'Bakery', 'BarOrPub', 'Brewery', 'CafeOrCoffeeShop', 'Distillery',
  'FastFoodRestaurant', 'IceCreamShop', 'Restaurant', 'Winery',
  // GovernmentOffice
  'GovernmentOffice', 'PostOffice',
  // HealthAndBeautyBusiness
  'HealthAndBeautyBusiness', 'BeautySalon', 'DaySpa', 'HairSalon', 'HealthClub', 'NailSalon',
  'TattooParlor',
  // HomeAndConstructionBusiness
  'HomeAndConstructionBusiness', 'Electrician', 'GeneralContractor', 'HVACBusiness', 'HousePainter',
  'Locksmith', 'MovingCompany', 'Plumber', 'RoofingContractor',
  // LegalService
  'LegalService', 'Attorney', 'Notary',
  // LodgingBusiness
  'LodgingBusiness', 'BedAndBreakfast', 'Campground', 'Hostel', 'Hotel', 'Motel', 'Resort',
  'VacationRental',
  // MedicalBusiness
  'MedicalBusiness', 'CommunityHealth', 'Dermatology', 'DietNutrition', 'Emergency', 'Geriatric',
  'Gynecologic', 'MedicalClinic', 'Midwifery', 'Nursing', 'Obstetric', 'Oncologic', 'Optician',
  'Optometric', 'Otolaryngologic', 'Pediatric', 'Pharmacy', 'Physician', 'Physiotherapy',
  'PlasticSurgery', 'Podiatric', 'PrimaryCare', 'Psychiatric', 'PublicHealth',
  // SportsActivityLocation
  'SportsActivityLocation', 'BowlingAlley', 'ExerciseGym', 'GolfCourse', 'PublicSwimmingPool',
  'SkiResort', 'SportsClub', 'StadiumOrArena', 'TennisComplex',
  // Store
  'Store', 'BikeStore', 'BookStore', 'ClothingStore', 'ComputerStore', 'ConvenienceStore',
  'DepartmentStore', 'ElectronicsStore', 'Florist', 'FurnitureStore', 'GardenStore', 'GroceryStore',
  'HardwareStore', 'HobbyShop', 'HomeGoodsStore', 'JewelryStore', 'LiquorStore', 'MensClothingStore',
  'MobilePhoneStore', 'MovieRentalStore', 'MusicStore', 'OfficeEquipmentStore', 'OutletStore',
  'PawnShop', 'PetStore', 'ShoeStore', 'SportingGoodsStore', 'TireShop', 'ToyStore', 'WholesaleStore',
]);

export const ORGANIZATION_TYPES: ReadonlySet<string> = new Set([
  'Organization', 'Airline', 'Consortium', 'Cooperative', 'Corporation', 'FundingScheme',
  'GovernmentOrganization', 'LibrarySystem', 'NGO', 'NewsMediaOrganization', 'PoliticalParty',
  'ResearchOrganization', 'SearchRescueOrganization', 'WorkersUnion',
  'OnlineBusiness', 'OnlineStore',
  'EducationalOrganization', 'CollegeOrUniversity', 'ElementarySchool', 'HighSchool', 'MiddleSchool',
  'Preschool', 'School',
  'MedicalOrganization', 'DiagnosticLab', 'MedicalClinic', 'Pharmacy', 'Physician', 'VeterinaryCare',
  'PerformingGroup', 'DanceGroup', 'MusicGroup', 'TheaterGroup',
  'Project', 'FundingAgency', 'ResearchProject',
  'SportsOrganization', 'SportsTeam',
  ...LOCAL_BUSINESS_TYPES,
]);

/** The node's @type values, without a schema.org prefix ("https://schema.org/Plumber" -> "Plumber"). */
export function schemaTypes(node: unknown): string[] {
  if (!node || typeof node !== 'object') return [];
  const type = (node as Record<string, unknown>)['@type'];
  const list = Array.isArray(type) ? type : type === undefined ? [] : [type];
  return list
    .filter((t): t is string => typeof t === 'string')
    .map((t) => t.replace(/^https?:\/\/schema\.org\//i, '').replace(/^schema:/i, ''));
}

export const isOrganizationType = (type: string): boolean => ORGANIZATION_TYPES.has(type);
export const isLocalBusinessType = (type: string): boolean => LOCAL_BUSINESS_TYPES.has(type);

/**
 * Every object in a JSON-LD document, nested ones included: a WebPage's `publisher`, a Service's
 * `provider` and the items of an `@graph` all describe entities on the page.
 */
export function allSchemaNodes(data: unknown): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const seen = new Set<unknown>();
  const visit = (value: unknown, depth: number) => {
    if (!value || typeof value !== 'object' || seen.has(value) || depth > 12) return;
    seen.add(value);
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    out.push(value as Record<string, unknown>);
    for (const child of Object.values(value as Record<string, unknown>)) visit(child, depth + 1);
  };
  visit(data, 0);
  return out;
}

/**
 * Properties whose value is an Organization or Person when it is given by reference alone, as
 * `{"@id": "https://example.com/#organization"}`: the entity is defined once for the site
 * (usually on the homepage) and pointed at from every other page.
 */
export const ENTITY_REFERENCE_PROPERTIES = ['publisher', 'provider', 'author', 'creator', 'brand', 'manufacturer', 'organizer', 'seller', 'copyrightHolder', 'parentOrganization', 'worksFor'];

/** True when a node points at an entity defined elsewhere through one of the properties above. */
export function referencesEntityById(node: Record<string, unknown>): boolean {
  return ENTITY_REFERENCE_PROPERTIES.some((prop) => {
    const value = node[prop];
    const refs = Array.isArray(value) ? value : [value];
    return refs.some(
      (ref) => !!ref && typeof ref === 'object' && typeof (ref as Record<string, unknown>)['@id'] === 'string' && schemaTypes(ref).length === 0,
    );
  });
}
