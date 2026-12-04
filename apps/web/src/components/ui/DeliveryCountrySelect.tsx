import { COUNTRIES, type Country } from '@fena/shared';
import { useId } from 'react';
import { COUNTRY_NAMES } from '../../format/labels';
import { fieldLabel, selectInput } from './styles';

export function DeliveryCountrySelect({
  value,
  onChange,
  profileCountry,
}: {
  value: Country;
  onChange: (country: Country) => void;
  /** The customer's default, marked in the list. */
  profileCountry: Country;
}) {
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className={fieldLabel}>
        Delivery country
      </label>
      <select
        id={id}
        className={selectInput}
        value={value}
        onChange={(e) => onChange(e.target.value as Country)}
      >
        {COUNTRIES.map((country) => (
          <option key={country} value={country}>
            {COUNTRY_NAMES[country]}
            {country === profileCountry ? ' (your default)' : ''}
          </option>
        ))}
      </select>
    </div>
  );
}
