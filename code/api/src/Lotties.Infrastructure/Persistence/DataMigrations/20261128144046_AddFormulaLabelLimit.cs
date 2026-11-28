using Microsoft.EntityFrameworkCore.Migrations;

#nullable disable

namespace Lotties.Infrastructure.Persistence.DataMigrations
{
    /// <inheritdoc />
    public partial class AddFormulaLabelLimit : Migration
    {
        /// <inheritdoc />
        protected override void Up(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.AddColumn<short>(
                name: "label_limit_minutes",
                schema: "lotties",
                table: "formulas",
                type: "smallint",
                nullable: true);
        }

        /// <inheritdoc />
        protected override void Down(MigrationBuilder migrationBuilder)
        {
            migrationBuilder.DropColumn(
                name: "label_limit_minutes",
                schema: "lotties",
                table: "formulas");
        }
    }
}
