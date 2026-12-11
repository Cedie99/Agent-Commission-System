import { Module } from '@nestjs/common';
import { CustomersController, CustomersService } from './customers';
import { MasterImportController, MasterImportService } from './import';
import { ListsController, ListsService } from './lists';
import { PriceFileController, PriceFileService } from './price-file';
import { RulesController, RulesService } from './rules';

/**
 * Commission master data (steps 1–5 of the commission workflow): the import of Finance's commission
 * workbook, customers and their assignment history, channel pricelists, commission rules versions,
 * TP agreements and special commissions. People (and their aliases) stay in PeopleModule.
 */
@Module({
  controllers: [MasterImportController, CustomersController, ListsController, PriceFileController, RulesController],
  providers: [MasterImportService, CustomersService, ListsService, PriceFileService, RulesService],
  exports: [RulesService, MasterImportService],
})
export class MasterDataModule {}
